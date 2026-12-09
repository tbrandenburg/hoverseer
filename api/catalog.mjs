import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';

const aliasPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const projectPattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9])?$/;

export async function loadCatalog(catalogFile, storageDir) {
  const entries = parse(await readFile(catalogFile, 'utf8'));
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new Error('The managed workflow catalog must map public names to Studio projects');
  }

  return Promise.all(Object.entries(entries).map(async ([name, project]) => {
    if (!aliasPattern.test(name) || typeof project !== 'string' || !projectPattern.test(project)) {
      throw new Error(`Invalid managed workflow entry: ${name}`);
    }
    const path = join(storageDir, project, 'workflow.yaml');
    const source = await readFile(path, 'utf8');
    const workflow = parse(source);
    const document = workflow?.document;
    if (typeof document?.workflowType !== 'string' || !document.workflowType.trim()
        || typeof document.taskQueue !== 'string' || !document.taskQueue.trim()) {
      throw new Error(`Missing workflowType or taskQueue in ${path}`);
    }

    const input = workflow.input?.schema;
    return {
      name,
      project,
      revision: createHash('sha256').update(source).digest('hex'),
      version: typeof document.version === 'string' ? document.version : undefined,
      type: document.workflowType,
      taskQueue: document.taskQueue,
      title: typeof document.title === 'string' ? document.title : name,
      summary: typeof document.summary === 'string' ? document.summary : undefined,
      inputSchema: input?.format === 'json' ? input.document : undefined,
    };
  }));
}

/** Compare saved managed definitions with the running API's catalog snapshot. */
export async function savedCatalogState(loaded, catalogFile, storageDir) {
  try {
    const saved = await loadCatalog(catalogFile, storageDir);
    const revisions = new Map(loaded.map(item => [item.name, item.project + ':' + item.revision]));
    return saved.length === revisions.size && saved.every(item => revisions.get(item.name) === item.project + ':' + item.revision)
      ? 'current' : 'changed';
  } catch {
    return 'invalid';
  }
}

/** Author-only inventory. A loaded catalog is not proof of worker health. */
export async function savedProjects(loaded, storageDir) {
  let requested = new Set();
  let mapping;
  try {
    mapping = parse(await readFile(join(storageDir, 'catalog.yaml'), 'utf8'));
    if (mapping && typeof mapping === 'object' && !Array.isArray(mapping)) requested = new Set(Object.values(mapping));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Legacy storage has no catalog.yaml under its workflow directory.
    requested = new Set(loaded.map(item => item.project));
  }
  const projects = new Map(loaded.map(item => [item.project, { project: item.project, state: 'missing' }]));
  for (const directory of await readdir(storageDir, { withFileTypes: true })) {
    const project = directory.name;
    if (!directory.isDirectory() || !projectPattern.test(project)) continue;
    const path = join(storageDir, project, 'workflow.yaml');
    let source;
    try {
      if (!(await lstat(path)).isFile()) continue;
      source = await readFile(path, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const revision = createHash('sha256').update(source).digest('hex');
    const entries = loaded.filter(item => item.project === project);
    const removed = mapping && entries.some(item => item.name && mapping[item.name] !== project);
    const added = mapping && Object.entries(mapping).some(([name, value]) => value === project && !entries.some(item => item.name === name));
    const state = !entries.length
      ? (requested.has(project) ? 'pending' : 'unpublished')
      : (!requested.has(project) || removed ? 'pending-removal' : added ? 'pending' : entries.every(item => item.revision === revision) ? 'loaded' : 'changed');
    projects.set(project, { project, state });
  }
  return [...projects.values()].sort((a, b) => a.project.localeCompare(b.project));
}
