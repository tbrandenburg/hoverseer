import assert from 'node:assert/strict';
import test from 'node:test';
import { namespaceFor, workspaceEntries, renderCompose } from '../deploy/workspaces.mjs';

const alice = 'ws_' + 'a'.repeat(32);
const bob = 'ws_' + 'b'.repeat(32);
const a = namespaceFor(alice);
const b = namespaceFor(bob);

test('one workspace ID determines its namespace, directory, workers and Studio URL', () => {
  const generated = renderCompose([alice, bob]);
  for (const [id, ns, port] of [[alice, a, 3100], [bob, b, 3101]]) {
    assert.ok(generated.includes(JSON.stringify(JSON.stringify({ [alice]: a, [bob]: b }))));
    assert.ok(generated.includes('studio-' + ns + ':'));
    assert.ok(generated.includes('http://studio-' + ns + ':3000'));
    assert.ok(generated.includes('zigflow-' + ns + ':'));
    assert.ok(generated.includes('cruncher-' + ns + ':'));
    assert.ok(generated.includes('./workspace-data/' + ns + ':/workflows'));
    assert.ok(generated.includes('./workspace-deployed/' + ns + ':/workspace-deployed:ro'));
    assert.ok(generated.includes('HOVERSEER_HITLY_WORKSPACE_ID: ' + id));
    assert.ok(generated.includes('ORIGIN: http://localhost:' + port));
    assert.ok(generated.includes('127.0.0.1:' + port + ':3000'));
    assert.ok(generated.includes('./.workspaces/' + ns + '.env'));
  }
  assert.ok(!generated.includes('HITLY_API_KEY'));
  assert.ok(generated.includes('ports: !reset []'));
});

test('appending a workspace preserves existing resource names and ports', () => {
  assert.deepEqual(workspaceEntries([alice, bob])[0], workspaceEntries([alice])[0]);
});

test('invalid, duplicate, traversal and manually paired workspace IDs are refused', () => {
  for (const ids of [[alice, alice], ['../other'], ['workspace-a'], ['ws_A'], { [alice]: 'workspace-b' }]) {
    assert.throws(() => renderCompose(ids));
  }
});

test('an empty managed deployment rejects unprovisioned user execution without legacy Studio or Temporal ports', () => {
  const generated = renderCompose([]);
  assert.ok(generated.includes('HOVERSEER_WORKSPACE_NAMESPACES: ' + JSON.stringify('{}')));
  assert.ok(generated.includes('ports: !reset []'));
  assert.ok(!generated.includes('cruncher-ws-'));
  assert.ok(!generated.endsWith('volumes:\n'));
});
