import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseWorkspaceNamespaces, routeRuns, loadWorkspaceExecutions } from './execution.mjs';

test('workspace namespace mapping is explicit, unique and never uses the default namespace', () => {
  assert.equal(parseWorkspaceNamespaces(undefined), null);
  assert.equal(parseWorkspaceNamespaces('{}').size, 0);
  assert.deepEqual([...parseWorkspaceNamespaces('{"ws-a":"workspace-a","ws-b":"workspace-b"}')], [
    ['ws-a', 'workspace-a'], ['ws-b', 'workspace-b'],
  ]);
  for (const source of ['[]', 'null', '{"ws-a":"default"}', '{"ws-a":"../other"}',
    '{"a":"same","b":"same"}', '{"a":7}']) {
    assert.throws(() => parseWorkspaceNamespaces(source));
  }
});

test('verified workspace routes every operation to the same worker namespace', async () => {
  const calls = [];
  const handlers = Object.fromEntries(['start', 'get', 'wait', 'cancel'].map(name =>
    [name, async (...args) => { calls.push([name, ...args]); return name; }]));
  const principal = { kind: 'user', id: 'alice', workspace: { id: 'a' } };
  const actual = { name: 'refund', taskQueue: 'private' };
  const routes = routeRuns({ workflow: {} }, new Map([
    ['a', { namespace: 'workspace-a', runs: handlers, catalog: [actual] }],
  ]));
  assert.equal(routes.namespace(principal), 'workspace-a');
  assert.equal(await routes.start({ name: 'refund' }, {}, 'key', principal), 'start');
  assert.equal(calls[0][1], actual);
  await routes.get('id', principal);
  await routes.wait('id', undefined, principal);
  await routes.cancel('id', principal);
  assert.deepEqual(calls.map(call => call[0]), ['start', 'get', 'wait', 'cancel']);
  const missing = { ...principal, workspace: { id: 'b' } };
  assert.equal(routes.namespace(missing), null);
  assert.throws(() => routes.get('id', missing), { status: 403 });
  assert.equal(routes.namespace({ kind: 'service' }), 'default');
  await assert.rejects(routes.start({ name: 'not-published' }, {}, 'key', principal), { status: 404 });
  await assert.rejects(routes.start({ name: 'refund', inputSchema: {} }, {}, 'key', principal), { status: 409 });
  await assert.rejects(routes.startWorkspace('not-published', {}, 'key', principal), { status: 404 });
  await assert.rejects(routes.startWorkspace('refund', {}, 'key', missing), { status: 403 });
  await assert.rejects(routes.startWorkspace('refund', {}, 'key', { kind: 'service' }), { status: 403 });
  assert.equal(await routes.startWorkspace('refund', {}, 'key', principal), 'start');
  assert.equal(calls.at(-1)[1], actual);
});

test('workspace catalogs can have different aliases and schemas', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hoverseer-catalogs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [ns, alias, type] of [['workspace-a', 'only-a', 'string'], ['workspace-b', 'only-b', 'number']]) {
    const dir = join(root, ns);
    await mkdir(join(dir, 'project'), { recursive: true });
    await writeFile(join(dir, 'catalog.yaml'), alias + ': project\n');
    await writeFile(join(dir, 'project', 'workflow.yaml'), JSON.stringify({
      document: { workflowType: 'test', taskQueue: 'test' },
      input: { schema: { format: 'json', document: { type } } },
    }));
  }
  for (const ns of ['workspace-a', 'workspace-b']) {
    await mkdir(join(root, ns, 'current'));
    await cp(join(root, ns, 'catalog.yaml'), join(root, ns, 'current', 'catalog.yaml'));
    await cp(join(root, ns, 'project'), join(root, ns, 'current', 'project'), { recursive: true });
  }
  const entries = await loadWorkspaceExecutions(new Map([['a', 'workspace-a'], ['b', 'workspace-b']]), {
    root, deployedRoot: root, createClient: () => ({ workflow: {} }),
  });
  assert.deepEqual(entries.get('a').catalog.map(({ name, inputSchema }) => ({ name, inputSchema })), [{ name: 'only-a', inputSchema: { type: 'string' } }]);
  assert.deepEqual(entries.get('b').catalog.map(({ name, inputSchema }) => ({ name, inputSchema })), [{ name: 'only-b', inputSchema: { type: 'number' } }]);
});
