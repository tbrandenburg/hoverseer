// An operator-owned immutable release of the catalog AND its published definitions.
// Author drafts are never mounted into a runtime worker.
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { loadCatalog } from './catalog.mjs';

const namespacePattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const projectPattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9])?$/;
const releasePattern = /^[0-9a-f]{64}$/;

function assertNamespace(namespace) {
  if (!namespacePattern.test(namespace ?? '')) throw Error('Invalid workspace namespace');
}
async function regular(path) {
  if (!(await lstat(path)).isFile()) throw Error('Expected regular file: ' + path);
  return readFile(path, 'utf8');
}
async function directory(path) {
  if (!(await lstat(path)).isDirectory()) throw Error('Expected regular directory: ' + path);
}
async function optionalStat(path) {
  try { return await lstat(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Only catalog-published projects belong in the release. In particular,
// unlisted shell drafts must not be registered with a Zigflow worker.
export async function snapshotSource(directoryPath) {
  await directory(directoryPath);
  const catalog = await regular(join(directoryPath, 'catalog.yaml'));
  const mapping = parse(catalog);
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw Error('Invalid workflow catalog');
  const projects = new Map();
  for (const [alias, project] of Object.entries(mapping)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) ||
        typeof project !== 'string' || !projectPattern.test(project)) throw Error('Invalid published workflow entry');
    await directory(join(directoryPath, project));
    if (!projects.has(project)) projects.set(project, await regular(join(directoryPath, project, 'workflow.yaml')));
  }
  // Same canonical representation for change detection and release identifiers.
  const definitions = [...projects].sort(([a], [b]) => a.localeCompare(b));
  const digest = createHash('sha256').update(JSON.stringify([catalog, definitions])).digest('hex');
  return { catalog, definitions, digest };
}

export async function prepareSnapshot(desiredRoot, deployedRoot, namespace) {
  assertNamespace(namespace);
  const source = join(desiredRoot, namespace);
  const initial = await snapshotSource(source);
  const destination = join(deployedRoot, namespace);
  await mkdir(join(destination, 'releases'), { recursive: true, mode: 0o755 });
  await directory(destination);
  const releases = join(destination, 'releases');
  const release = join(releases, initial.digest);
  if (await optionalStat(release)) {
    if ((await snapshotSource(release)).digest !== initial.digest) throw Error('Existing release content was modified');
  } else {
    const temp = await mkdtemp(join(releases, '.candidate-'));
    try {
      await writeFile(join(temp, 'catalog.yaml'), initial.catalog, { mode: 0o444 });
      for (const [project, definition] of initial.definitions) {
        const path = join(temp, project);
        await mkdir(path, { mode: 0o755 });
        await writeFile(join(path, 'workflow.yaml'), definition, { mode: 0o444 });
      }
      await loadCatalog(join(temp, 'catalog.yaml'), temp);
      // A Studio save during the copy must never produce a mixed release.
      if ((await snapshotSource(source)).digest !== initial.digest) throw Error('Saved definitions changed during snapshot preparation');
      // mkdtemp defaults to 0700 regardless of umask; runtime API and Zigflow
      // are unprivileged and need to traverse this read-only release directory.
      await chmod(temp, 0o755);
      await rename(temp, release);
    } catch (error) {
      // Another operator might have installed the same immutable release.
      if (!(await optionalStat(release)) || (await snapshotSource(release)).digest !== initial.digest) throw error;
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  return initial.digest;
}

export async function verifySnapshot(desiredRoot, deployedRoot, namespace, digest) {
  assertNamespace(namespace);
  if (!releasePattern.test(digest ?? '')) throw Error('Invalid release digest');
  const release = join(deployedRoot, namespace, 'releases', digest);
  if ((await snapshotSource(release)).digest !== digest) throw Error('Deployed release has been modified');
  if ((await snapshotSource(join(desiredRoot, namespace))).digest !== digest) {
    throw Error('Saved definitions changed since preparation; restart activation');
  }
}

export async function activateSnapshot(desiredRoot, deployedRoot, namespace, digest) {
  await verifySnapshot(desiredRoot, deployedRoot, namespace, digest);
  const root = join(deployedRoot, namespace);
  const current = join(root, 'current');
  const previous = await optionalStat(current);
  if (previous && !previous.isSymbolicLink()) throw Error('Refusing to overwrite an unmanaged deployed snapshot');
  const temporary = join(root, '.current-' + randomUUID());
  try {
    await symlink('releases/' + digest, temporary);
    await rename(temporary, current); // atomic pointer replacement
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function initializeSnapshot(desiredRoot, deployedRoot, namespace) {
  assertNamespace(namespace);
  const current = join(deployedRoot, namespace, 'current');
  const existing = await optionalStat(current);
  if (existing) {
    if (!existing.isSymbolicLink() || !/^releases\/[0-9a-f]{64}$/.test(await readlink(current))) {
      throw Error('Invalid deployed snapshot pointer; manual recovery required');
    }
    const active = join(deployedRoot, namespace, await readlink(current));
    if ((await snapshotSource(active)).digest !== (await readlink(current)).slice('releases/'.length)) {
      throw Error('Deployed snapshot does not match its release digest');
    }
    return false; // never activate drafts on an unrelated start/restart
  }
  const digest = await prepareSnapshot(desiredRoot, deployedRoot, namespace);
  await activateSnapshot(desiredRoot, deployedRoot, namespace, digest);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, namespace, digest] = process.argv.slice(2);
  const desired = process.env.HOVERSEER_WORKSPACE_ROOT ?? '/workspace-data';
  const deployed = process.env.HOVERSEER_SNAPSHOT_OUTPUT ?? '/snapshot-output';
  if (action === 'init') console.log((await initializeSnapshot(desired, deployed, namespace)) ? 'Snapshot initialized' : 'Snapshot preserved');
  else if (action === 'prepare') console.log(await prepareSnapshot(desired, deployed, namespace));
  else if (action === 'verify') await verifySnapshot(desired, deployed, namespace, digest);
  else if (action === 'activate') await activateSnapshot(desired, deployed, namespace, digest);
  else throw Error('Usage: snapshot.mjs init|prepare|verify|activate NAMESPACE [DIGEST]');
}
