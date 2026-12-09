import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { savedProjects } from './catalog.mjs';

test('saved project inventory uses loaded revisions and ignores symlink projects and files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hoverseer-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const project of ['loaded', 'changed', 'draft', 'linked-file', 'invalid.name']) {
    await mkdir(join(root, project));
    if (project !== 'linked-file') await writeFile(join(root, project, 'workflow.yaml'), project);
  }
  await symlink(join(root, 'draft'), join(root, 'linked-directory'));
  await symlink(join(root, 'draft', 'workflow.yaml'), join(root, 'linked-file', 'workflow.yaml'));
  const loaded = [
    { project: 'loaded', revision: createHash('sha256').update('loaded').digest('hex') },
    { project: 'changed', revision: 'previous' },
    { project: 'missing', revision: 'previous' },
  ];
  assert.deepEqual(await savedProjects(loaded, root), [
    { project: 'changed', state: 'changed' },
    { project: 'draft', state: 'unpublished' },
    { project: 'loaded', state: 'loaded' },
    { project: 'missing', state: 'missing' },
  ]);
});

test('inventory detects pending aliases on a project that already has a running version', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hoverseer-aliases-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'flow'));
  await writeFile(join(root, 'flow', 'workflow.yaml'), 'source');
  const revision = createHash('sha256').update('source').digest('hex');
  const loaded = [{ project: 'flow', name: 'first', revision }];
  await writeFile(join(root, 'catalog.yaml'), 'first: flow\nsecond: flow\n');
  assert.deepEqual(await savedProjects(loaded, root), [{ project: 'flow', state: 'pending' }]);
  await writeFile(join(root, 'catalog.yaml'), 'second: flow\n');
  assert.deepEqual(await savedProjects(loaded, root), [{ project: 'flow', state: 'pending-removal' }]);
});
