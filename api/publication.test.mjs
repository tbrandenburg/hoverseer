import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPublication, changePublication, createProject, exportProject } from './publication.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'hoverseer-publication-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  await writeFile(join(root, 'catalog.yaml'), 'known: alpha\n');
  for (const project of ['alpha', 'saved']) {
    await mkdir(join(root, project));
    await writeFile(join(root, project, 'workflow.yaml'), 'document:\n  workflowType: test\n  taskQueue: queue\n');
  }
  return root;
}

test('author stages a publish then unpublish without changing executable definitions', async t => {
  const root = await fixture(t);
  const initial = await readPublication(root);
  assert.deepEqual(initial.projects, ['alpha', 'saved']);
  const staged = await changePublication(root, { action: 'publish', alias: 'my-workflow', project: 'saved', etag: initial.etag });
  assert.equal(staged.mapping['my-workflow'], 'saved');
  assert.match(await readFile(join(root, 'catalog.yaml'), 'utf8'), /my-workflow: saved/);
  const removed = await changePublication(root, { action: 'unpublish', alias: 'my-workflow', etag: staged.etag });
  assert.equal(removed.mapping['my-workflow'], undefined);
  assert.equal((await readFile(join(root, 'saved', 'workflow.yaml'), 'utf8')).includes('taskQueue: queue'), true);
});

test('ETag prevents stale updates and two concurrent authors never overwrite each other', async t => {
  const root = await fixture(t);
  const initial = await readPublication(root);
  const writes = await Promise.allSettled([
    changePublication(root, { action: 'publish', alias: 'one', project: 'saved', etag: initial.etag }),
    changePublication(root, { action: 'publish', alias: 'two', project: 'saved', etag: initial.etag }),
  ]);
  assert.equal(writes.filter(w => w.status === 'fulfilled').length, 1);
  assert.equal(writes.filter(w => w.status === 'rejected' && w.reason.status === 409).length, 1);
  assert.equal(Object.keys((await readPublication(root)).mapping).length, 2);
  assert.equal((await readPublication(root)).etag === initial.etag, false);
});

test('traversal, invalid aliases and symlink projects are refused', async t => {
  const root = await fixture(t);
  const { etag } = await readPublication(root);
  for (const [alias, project] of [['../evil', 'saved'], ['valid', '../other'], ['Admin', 'saved']]) {
    await assert.rejects(changePublication(root, { action: 'publish', alias, project, etag }), { status: 400 });
  }
  await symlink(join(root, 'saved'), join(root, 'linked'));
  await assert.rejects(changePublication(root, { action: 'publish', alias: 'linked', project: 'linked', etag }), { status: 400 });
  assert.deepEqual((await readPublication(root)).mapping, { known: 'alpha' });
});

test('a stale catalog cannot be overwritten and no temporary files survive', async t => {
  const root = await fixture(t);
  const { etag } = await readPublication(root);
  await writeFile(join(root, 'catalog.yaml'), 'known: alpha\nextra: saved\n');
  await assert.rejects(changePublication(root, { action: 'unpublish', alias: 'known', etag }), { status: 409 });
  assert.deepEqual((await readPublication(root)).mapping, { known: 'alpha', extra: 'saved' });
});

test('new and imported drafts round-trip without publication; reject invalid names and overwrite', async t => {
  const root = await fixture(t);
  const initial = await readPublication(root);
  await createProject(root, { project: 'new-flow', yaml: '' });
  const source = await exportProject(root, 'new-flow');
  assert.match(source, /workflowType: new-flow/);
  await createProject(root, { project: 'imported', yaml: source });
  assert.equal(await exportProject(root, 'imported'), source.trim());
  assert.deepEqual((await readPublication(root)).mapping, initial.mapping);
  await assert.rejects(createProject(root, { project: 'new-flow', yaml: '' }), { status: 409 });
  await assert.rejects(createProject(root, { project: '../other', yaml: '' }), { status: 400 });
  await assert.rejects(createProject(root, { project: 'broken', yaml: 'document: {}' }), { status: 422 });
  await symlink(join(root, 'new-flow'), join(root, 'linked'));
  await assert.rejects(exportProject(root, 'linked'), { status: 400 });
  await assert.rejects(exportProject(root, '../other'), { status: 400 });
  await assert.rejects(exportProject(root, 'missing'), { status: 404 });
});

test('publishing a draft cannot replace a different project using the same workflow name', async t => {
  const root = await fixture(t);
  const { etag } = await readPublication(root);
  await assert.rejects(changePublication(root, { action: 'publish', alias: 'known', project: 'saved', etag }), { status: 409 });
  assert.deepEqual((await readPublication(root)).mapping, { known: 'alpha' });
});

test('creation runs the supplied Studio validation before creating any project files', async t => {
  const root = await fixture(t);
  await assert.rejects(createProject(root, { project: 'rejected', yaml: '' }, () => { throw Error('Schema rejected'); }), /Schema rejected/);
  assert.ok(!(await readPublication(root)).projects.includes('rejected'));
});
