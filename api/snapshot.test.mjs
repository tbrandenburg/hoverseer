import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, readlink, rm, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareSnapshot, initializeSnapshot, verifySnapshot, activateSnapshot } from './snapshot.mjs';
import { loadCatalog } from './catalog.mjs';

const definition = value => JSON.stringify({
  document: { workflowType: 'test', taskQueue: 'queue', title: value },
  input: { schema: { format: 'json', document: { type: 'object', properties: { value: { type: 'string' } } } } },
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'hoverseer-snapshots-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const drafts = join(root, 'drafts');
  const deployed = join(root, 'deployed');
  for (const [ns, project] of [['workspace-a', 'alpha'], ['workspace-b', 'beta']]) {
    const dir = join(drafts, ns);
    await mkdir(join(dir, project), { recursive: true });
    await mkdir(join(dir, 'unpublished'));
    await writeFile(join(dir, 'catalog.yaml'), project + ': ' + project + '\n');
    await writeFile(join(dir, project, 'workflow.yaml'), definition(project));
    await writeFile(join(dir, 'unpublished', 'workflow.yaml'), definition('unpublished'));
  }
  return { drafts, deployed, root };
}

test('migration captures only published definitions; subsequent initialization never deploys drafts', async t => {
  const { drafts, deployed } = await fixture(t);
  assert.equal(await initializeSnapshot(drafts, deployed, 'workspace-a'), true);
  const pointer = join(deployed, 'workspace-a', 'current');
  const original = await readlink(pointer);
  const active = join(deployed, 'workspace-a', 'current');
  assert.deepEqual((await loadCatalog(join(active, 'catalog.yaml'), active)).map(item => item.name), ['alpha']);
  await assert.rejects(stat(join(active, 'unpublished', 'workflow.yaml')), { code: 'ENOENT' });
  await writeFile(join(drafts, 'workspace-a', 'catalog.yaml'), 'alpha: alpha\nprivate: unpublished\n');
  assert.equal(await initializeSnapshot(drafts, deployed, 'workspace-a'), false);
  assert.equal(await readlink(pointer), original);
  assert.deepEqual((await loadCatalog(join(active, 'catalog.yaml'), active)).map(item => item.name), ['alpha']);
});

test('one workspace activation never leaks another workspace pending alias or schema on API restart', async t => {
  const { drafts, deployed } = await fixture(t);
  for (const ns of ['workspace-a', 'workspace-b']) await initializeSnapshot(drafts, deployed, ns);
  const bPointer = await readlink(join(deployed, 'workspace-b', 'current'));
  await writeFile(join(drafts, 'workspace-b', 'catalog.yaml'), 'beta: beta\nstaged-b: unpublished\n');
  await writeFile(join(drafts, 'workspace-b', 'beta', 'workflow.yaml'), definition('pending schema'));
  await writeFile(join(drafts, 'workspace-a', 'catalog.yaml'), 'alpha: alpha\nprivate-a: unpublished\n');
  const digest = await prepareSnapshot(drafts, deployed, 'workspace-a');
  await verifySnapshot(drafts, deployed, 'workspace-a', digest);
  await activateSnapshot(drafts, deployed, 'workspace-a', digest);
  const freshA = join(deployed, 'workspace-a', 'current');
  const freshB = join(deployed, 'workspace-b', 'current');
  assert.deepEqual((await loadCatalog(join(freshA, 'catalog.yaml'), freshA)).map(i => i.name), ['alpha', 'private-a']);
  assert.deepEqual((await loadCatalog(join(freshB, 'catalog.yaml'), freshB)).map(i => i.name), ['beta']);
  assert.equal(await readlink(join(deployed, 'workspace-b', 'current')), bPointer);
  assert.equal((await loadCatalog(join(freshB, 'catalog.yaml'), freshB))[0].title, 'beta');
});

test('invalid saved workflow and concurrent edits cannot replace the active pointer', async t => {
  const { drafts, deployed } = await fixture(t);
  await initializeSnapshot(drafts, deployed, 'workspace-a');
  const ptr = join(deployed, 'workspace-a', 'current');
  const original = await readlink(ptr);
  await writeFile(join(drafts, 'workspace-a', 'alpha', 'workflow.yaml'), 'document: {}\n');
  await assert.rejects(prepareSnapshot(drafts, deployed, 'workspace-a'), /Missing workflowType/);
  assert.equal(await readlink(ptr), original);
  await writeFile(join(drafts, 'workspace-a', 'alpha', 'workflow.yaml'), definition('edited'));
  const candidate = await prepareSnapshot(drafts, deployed, 'workspace-a');
  await writeFile(join(drafts, 'workspace-a', 'alpha', 'workflow.yaml'), definition('edited again'));
  await assert.rejects(activateSnapshot(drafts, deployed, 'workspace-a', candidate), /changed since preparation/);
  assert.equal(await readlink(ptr), original);
});

test('symlinked staged projects are refused without modifying an active deployment', async t => {
  const { drafts, deployed } = await fixture(t);
  await initializeSnapshot(drafts, deployed, 'workspace-a');
  const ptr = join(deployed, 'workspace-a', 'current');
  const original = await readlink(ptr);
  await symlink(join(drafts, 'workspace-b', 'beta'), join(drafts, 'workspace-a', 'linked'));
  await writeFile(join(drafts, 'workspace-a', 'catalog.yaml'), 'linked: linked\n');
  await assert.rejects(prepareSnapshot(drafts, deployed, 'workspace-a'), /regular directory/);
  assert.equal(await readlink(ptr), original);
});

test('candidate release contents are immutable after preparation', async t => {
  const { drafts, deployed } = await fixture(t);
  const id = await prepareSnapshot(drafts, deployed, 'workspace-a');
  await verifySnapshot(drafts, deployed, 'workspace-a', id);
  const release = join(deployed, 'workspace-a', 'releases', id);
  assert.equal((await stat(release)).mode & 0o777, 0o755, 'API/worker users must traverse the release');
  const source = await readFile(join(release, 'catalog.yaml'), 'utf8');
  assert.equal(source, 'alpha: alpha\n');
});
