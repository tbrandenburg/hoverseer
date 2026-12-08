import assert from 'node:assert/strict';
import test from 'node:test';
import { validateHitlyBinding } from '../integrations/hitly/client.mjs';

const workspaceId = 'ws_' + 'a'.repeat(32);
const namespace = workspaceId.replace('_', '-');
const projectId = 'prj_' + 'b'.repeat(32);
const apiKey = 'hitly_' + 'c'.repeat(32);
const valid = { workspaceId, namespace, projectId, plugin: 'temporal', status: 'live', address: 'temporal:7233' };
const options = { workspaceId, namespace, projectId, apiKey };
const response = body => async () => new Response(JSON.stringify(body));

test('accepts only the exact key, project, workspace and Temporal binding', async () => {
  await validateHitlyBinding({ ...options, fetchImpl: async (url, init) => {
    assert.equal(url.pathname, '/api/v1/projects/' + projectId + '/binding');
    assert.equal(init.headers.authorization, 'Bearer ' + apiKey);
    return response(valid)();
  } });
  for (const patch of [
    { workspaceId: 'ws_' + 'd'.repeat(32) }, { projectId: 'prj_' + 'd'.repeat(32) },
    { namespace: 'default' }, { address: 'other:7233' }, { status: 'archived' }, { plugin: 'http' },
  ]) {
    await assert.rejects(validateHitlyBinding({ ...options, fetchImpl: response({ ...valid, ...patch }) }), /binding could not be verified/);
  }
  await assert.rejects(validateHitlyBinding({ ...options, fetchImpl: async () => new Response(null, { status: 401 }) }), /binding could not be verified/);
  await assert.rejects(validateHitlyBinding({ ...options, namespace: 'default', fetchImpl: () => assert.fail('must not fetch') }), /Invalid workspace/);
});
