import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuns, runOwnerAttribute, runOwnerKey } from './runs.mjs';
import { ensureRunHistoryIndex } from './run-history-index.mjs';

const alice = { kind: 'user', id: 'alice', workspace: { id: 'team' } };
const bob = { ...alice, id: 'bob' };
const other = { ...alice, workspace: { id: 'other' } };
const memo = { hoverseerWorkflow: 'review', hoverseerUserId: 'alice', hoverseerWorkspaceId: 'team' };
const row = { workflowId: 'hoverseer-' + 'a'.repeat(48), memo, status: { name: 'COMPLETED' }, startTime: new Date(0) };

test('only exact user/workspace indexed runs are returned, never outputs or foreign metadata', async () => {
  let captured;
  const client = {
    connection: { withDeadline: (_, fn) => fn() },
    workflow: {
      async *list(options) {
        captured = options;
        yield { ...row, memo: { ...memo, hoverseerUserId: 'bob' } };
        yield { ...row, memo: { ...memo, hoverseerWorkspaceId: 'other' } };
        yield { ...row, memo: { ...memo, private: 'do not expose' } };
        yield { ...row, memo: { hoverseerWorkflow: 'legacy', hoverseerUserId: 'alice' } };
      },
    },
  };
  const runs = createRuns(client, { history: true });
  assert.equal((await runs.recent(alice)).length, 1);
  assert.deepEqual(await runs.recent(alice), [{ workflowId: row.workflowId, workflow: 'review', status: 'COMPLETED', startTime: new Date(0).toISOString() }]);
  assert.equal(captured.query, runOwnerAttribute + " = '" + runOwnerKey(alice) + "'");
  assert.notEqual(runOwnerKey(alice), runOwnerKey(bob));
  assert.notEqual(runOwnerKey(alice), runOwnerKey(other));
  await assert.rejects(runs.recent({ kind: 'service' }), { status: 403 });
  await assert.rejects(createRuns(client).recent(alice), { status: 503 });
});

test('registration is idempotent and never replaces an incompatible attribute', async () => {
  let type, adds = 0;
  const connection = { withDeadline: (_, fn) => fn(), operatorService: {
    async listSearchAttributes() { return { customAttributes: type === undefined ? {} : { [runOwnerAttribute]: type } }; },
    async addSearchAttributes(request) { adds++; assert.equal(request.namespace, 'team'); type = request.searchAttributes[runOwnerAttribute]; },
  } };
  assert.equal(await ensureRunHistoryIndex(connection, 'team'), true);
  assert.equal(await ensureRunHistoryIndex(connection, 'team'), true);
  assert.equal(adds, 1);
  type = 1;
  assert.equal(await ensureRunHistoryIndex(connection, 'team'), false);
  assert.equal(adds, 1);
});
