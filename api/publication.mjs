// Filesystem publication is desired state only. The operator owns activation.
// The enclosing protected Studio hook supplies live HITLy owner/admin checks.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';

const aliasPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const projectPattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9])?$/;

export class PublicationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function realFile(path) {
  try {
    if (!(await lstat(path)).isFile()) throw new PublicationError(400, 'Expected a regular file');
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new PublicationError(404, 'Saved file not found');
    throw error;
  }
}
async function desired(root) {
  const source = await realFile(join(root, 'catalog.yaml'));
  let mapping;
  try { mapping = parse(source); } catch { throw new PublicationError(422, 'Invalid saved catalog YAML'); }
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) ||
      Object.entries(mapping).some(([alias, project]) =>
        !aliasPattern.test(alias) || typeof project !== 'string' || !projectPattern.test(project))) {
    throw new PublicationError(422, 'Invalid saved catalog mapping');
  }
  return { mapping, etag: createHash('sha256').update(source).digest('hex') };
}

export async function readPublication(root) {
  const { mapping, etag } = await desired(root);
  const projects = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !projectPattern.test(entry.name)) continue;
    try {
      if ((await lstat(join(root, entry.name, 'workflow.yaml'))).isFile()) projects.push(entry.name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { mapping, etag, projects: projects.sort() };
}

export async function changePublication(root, { action, alias, project, etag } = {}) {
  if (!['publish', 'unpublish'].includes(action) || !aliasPattern.test(alias ?? '') ||
      typeof etag !== 'string' || !/^[0-9a-f]{64}$/.test(etag) ||
      (action === 'publish' && (typeof project !== 'string' || !projectPattern.test(project)))) {
    throw new PublicationError(400, 'Invalid publication request');
  }
  const lockPath = join(root, '.catalog-publication.lock');
  let lock;
  try {
    lock = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') throw new PublicationError(409, 'Another publication edit is in progress');
    throw error;
  }
  let temp;
  try {
    const current = await desired(root);
    if (current.etag !== etag) throw new PublicationError(409, 'Saved catalog changed; refresh and retry');
    if (action === 'publish') {
      const dir = join(root, project);
      if (!(await lstat(dir)).isDirectory()) throw new PublicationError(400, 'Invalid saved project directory');
      await realFile(join(dir, 'workflow.yaml'));
      if (Object.hasOwn(current.mapping, alias) && current.mapping[alias] !== project) {
        throw new PublicationError(409, 'Workflow name is already in use');
      }
      current.mapping[alias] = project;
    } else {
      if (!Object.hasOwn(current.mapping, alias)) throw new PublicationError(404, 'Alias is not published');
      delete current.mapping[alias];
    }
    const next = stringify(current.mapping);
    temp = join(root, '.catalog-publication-' + randomUUID());
    await writeFile(temp, next, { flag: 'wx', mode: 0o644 });
    await rename(temp, join(root, 'catalog.yaml'));
    temp = undefined;
    return { ...await readPublication(root), staged: true };
  } finally {
    if (temp) await rm(temp, { force: true });
    await lock.close();
    await rm(lockPath, { force: true });
  }
}

export async function createProject(root, { project, yaml } = {}, validate = () => {}) {
  if (typeof project !== 'string' || project.length > 60 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(project) ||
      typeof yaml !== 'string' || yaml.length > 256000) throw new PublicationError(400, 'Invalid project name or YAML');
  const source = yaml.trim() || stringify({
    document: { dsl: '1.0.0', taskQueue: project, workflowType: project, version: '0.1.0', title: project },
    input: { schema: { format: 'json', document: { type: 'object', required: ['message'], properties: { message: { type: 'string' } } } } },
    do: [{ [project]: { do: [{ result: { set: { message: '${ $input.message }' } } }] } }],
  });
  let definition;
  try { definition = parse(source); } catch { throw new PublicationError(422, 'Invalid workflow YAML'); }
  if (typeof definition?.document?.workflowType !== 'string' || !definition.document.workflowType.trim() ||
      typeof definition.document.taskQueue !== 'string' || !definition.document.taskQueue.trim() || !Array.isArray(definition.do) || !definition.do.length) throw new PublicationError(422, 'Workflow document and tasks are required');
  validate(definition);
  const dir = join(root, project);
  try { await mkdir(dir); } catch (error) {
    if (error.code === 'EEXIST') throw new PublicationError(409, 'Project already exists');
    throw error;
  }
  try { await writeFile(join(dir, 'workflow.yaml'), source, { flag: 'wx' }); }
  catch (error) { await rm(dir, { recursive: true, force: true }); throw error; }
  return { project };
}

export async function exportProject(root, project) {
  if (typeof project !== 'string' || !projectPattern.test(project)) throw new PublicationError(400, 'Invalid project name');
  const dir = join(root, project);
  try { if (!(await lstat(dir)).isDirectory()) throw new PublicationError(400, 'Invalid saved project directory'); }
  catch (error) { if (error.code === 'ENOENT') throw new PublicationError(404, 'Saved project not found'); throw error; }
  return realFile(join(dir, 'workflow.yaml'));
}
