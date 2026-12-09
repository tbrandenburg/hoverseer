import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { buildServer } from './server.mjs';
import { readFields, supportsFields, workspaceFromPath, workspacePath, runFromPath, runPath, sameSessionContext } from './workflows-ui/app.mjs';

const storageDir = fileURLToPath(new URL('../workflows', import.meta.url));
const defaultCatalog = fileURLToPath(new URL('../workflows/catalog.yaml', import.meta.url));
const auth = { authorization: 'Bearer test-token' };
const refundRoute = '/v1/workflows/refund-review/runs';

async function installApi(t, { catalogFile = defaultCatalog, token = 'test-token' } = {}) {
  const runs = new Map();
  const client = {
    connection: { withDeadline: (_deadline, operation) => operation() },
    workflow: {
      async start(type, options) {
        if (runs.has(options.workflowId)) {
          throw new WorkflowExecutionAlreadyStartedError('Already started', options.workflowId, type);
        }
        const run = { type, ...options, runId: 'run-1', status: { name: 'COMPLETED' } };
        runs.set(options.workflowId, run);
        return { firstExecutionRunId: run.runId };
      },
      getHandle(id) {
        return {
          describe: async () => runs.get(id),
          result: async () => ({ status: 'auto_approved' }),
        };
      },
    },
  };
  const app = await buildServer({ client, catalogFile, token, storageDir });
  t.after(() => app.close());
  return { app, runs };
}

test('OpenAPI discovers each enabled workflow and its Zigflow input schema', async t => {
  const { app } = await installApi(t);
  const response = await app.inject('/openapi.json');
  assert.equal(response.statusCode, 200);
  const spec = response.json();
  assert.deepEqual(Object.keys(spec.paths).sort(), [
    '/.well-known/agent-card.json', '/a2a/message:send', '/a2a/tasks/{id}', '/a2a/tasks/{id}:cancel',
    '/mcp', '/openapi.json', '/v1/runs/{workflowId}', '/v1/workflows',
    '/v1/workflows/article-review/runs', refundRoute,
  ]);
  const refund = spec.paths[refundRoute].post;
  assert.deepEqual(refund.requestBody.content['application/json'].schema.required, ['orderId', 'amountCents']);
  assert.deepEqual(refund.security, [{ bearerAuth: [] }]);
  assert.equal(refund.responses['202'].headers.Location.schema.type, 'string');
});

test('only explicitly managed projects are callable or advertised', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'hoverseer-catalog-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const catalogFile = join(directory, 'managed-workflows.yaml');
  await writeFile(catalogFile, 'editorial: article-review\n');
  const { app } = await installApi(t, { catalogFile });
  const list = (await app.inject('/v1/workflows')).json();
  assert.deepEqual(list.map(entry => entry.name), ['editorial']);
  assert.equal((await app.inject({ method: 'POST', url: refundRoute, headers: auth, payload: {} })).statusCode, 404);
});

test('starts require auth and retries reuse the execution with matching input', async t => {
  const { app, runs } = await installApi(t);
  const call = (payload, headers) => app.inject({ method: 'POST', url: refundRoute, headers, payload });
  const input = { orderId: 'r1', amountCents: 5000 };
  assert.equal((await call(input, {})).statusCode, 401);
  const headers = { ...auth, 'idempotency-key': 'test-key' };
  assert.equal((await call('{broken', { ...headers, 'content-type': 'application/json' })).statusCode, 400);
  const response = await call(input, headers);
  assert.equal(response.statusCode, 202);
  const run = response.json();
  assert.equal(response.headers.location, run.statusUrl);
  assert.deepEqual((await call({ amountCents: 5000, orderId: 'r1' }, headers)).json(), run);
  assert.equal((await call({ ...input, amountCents: 15000 }, headers)).statusCode, 409);
  assert.equal(runs.size, 1);
  const scheduled = runs.get(run.workflowId);
  assert.equal(scheduled.type, 'refundReview');
  assert.equal(scheduled.taskQueue, 'refund-review');
  assert.deepEqual(scheduled.args, [input]);
  assert.equal((await app.inject(run.statusUrl)).statusCode, 401);
  const status = (await app.inject({ url: run.statusUrl, headers: auth })).json();
  assert.equal(status.status, 'COMPLETED');
  assert.deepEqual(status.result, { status: 'auto_approved' });
});

test('the workflow UI serves its own assets and exposes catalog revision metadata', async t => {
  const { app } = await installApi(t);
  const page = await app.inject('/workflows');
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.match(page.headers['content-security-policy'], /form-action 'none'/);
  assert.match(page.body, /data-studio="http:\/\/localhost:3000\/"/);
  assert.doesNotMatch(page.body, /test-token/);
  assert.match(page.body, /<header[\s\S]*id="identity"[\s\S]*<\/header>/);
  const version = (await readFile(new URL('../VERSION', import.meta.url), 'utf8')).trim();
  assert.ok(page.body.includes('id="hoverseer-version">v' + version + '</span>'));
  assert.ok(page.body.indexOf('id="workflows-card"') < page.body.indexOf('id="approvals-card"'));
  assert.ok(page.body.indexOf('id="approvals-card"') < page.body.indexOf('id="runs-card"'));
  assert.ok(page.body.indexOf('id="runs-card"') < page.body.indexOf('id="studio-card"'));
  assert.doesNotMatch(page.body, /id="saved-projects"/);
  assert.match(page.body, /id="author-actions"[^>]*hidden/);
  assert.match(page.body, /id="import-workflow-link"/);
  assert.match(page.body, /<dialog id="author-dialog"/);
  assert.equal((await app.inject('/v1/workspace/authoring')).statusCode, 401);
  assert.equal((await app.inject({ url: '/v1/workspace/authoring', headers: auth })).statusCode, 403);
  assert.equal((await app.inject('/v1/workspace/projects')).statusCode, 401);
  assert.equal((await app.inject({ url: '/v1/workspace/projects', headers: auth })).statusCode, 403);
  const script = await app.inject('/workflows/app.mjs');
  assert.match(script.headers['content-type'], /^text\/javascript/);
  assert.equal((await app.inject('/workflows/style.css')).statusCode, 200);
  const entries = (await app.inject('/v1/workflows')).json();
  const refund = entries.find(entry => entry.name === 'refund-review');
  assert.equal(refund.project, 'refund-review');
  assert.match(refund.revision, /^[a-f0-9]{64}$/);
  assert.equal(refund.startUrl, refundRoute);
});

test('the run form serializes primitive input and falls back for complex schemas', () => {
  assert.ok(supportsFields({ type: 'object', properties: { amount: { type: 'integer' } } }));
  assert.ok(!supportsFields({ type: 'object', properties: { filters: { type: 'array' } } }));
  assert.ok(!supportsFields({ type: 'object', properties: { status: { type: 'string', enum: ['open'] } } }));
  assert.deepEqual(readFields([
    ['id', 'string', 'r1'], ['amount', 'integer', '5000'],
    ['notify', 'boolean', 'false'], ['note', 'string', ''],
  ]), { id: 'r1', amount: 5000, notify: false });
});

test('workspace landing and workflow URLs serve the same non-secret shell', async t => {
  const { app } = await installApi(t);
  for (const url of ['/w/ws_test', '/w/ws_test/workflows']) {
    const page = await app.inject(url);
    assert.equal(page.statusCode, 200);
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.doesNotMatch(page.body, /test-token/);
  }
  assert.equal(workspaceFromPath('/w/ws_test/workflows'), 'ws_test');
  assert.equal(workspaceFromPath('/w/ws_test'), 'ws_test');
  assert.equal(workspaceFromPath('/w/%2Fother'), null);
  assert.equal(workspaceFromPath('/workflows'), null);
  assert.equal(workspacePath('ws_test', true), '/w/ws_test/workflows');
  assert.throws(() => workspacePath('../other'));
});

test('run permalinks use only a valid workspace and run ID and expose no run data in the shell', async t => {
  const { app } = await installApi(t);
  const id = 'hoverseer-' + 'a'.repeat(48);
  const path = runPath('ws_test', id);
  assert.equal(workspaceFromPath(path), 'ws_test');
  assert.equal(runFromPath(path), id);
  assert.equal(runFromPath('/w/ws_test/runs/not-a-run'), null);
  assert.throws(() => runPath('ws_test', '../other'));
  assert.throws(() => runPath('../other', id));
  const page = await app.inject(path);
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.doesNotMatch(page.body, /test-token/);
  assert.equal((await app.inject('/v1/runs/' + id)).statusCode, 401);
});

test('session revalidation preserves only the same user, workspace and permissions', () => {
  const identity = { kind: 'user', id: 'alice', name: 'Alice', workspace: { id: 'team', name: 'Team', role: 'member' }, workspaceExecution: true, executionNamespace: 'ws-team', studioUrl: null };
  assert.equal(sameSessionContext(identity, structuredClone(identity)), true);
  assert.equal(sameSessionContext(identity, { ...identity, id: 'bob' }), false);
  assert.equal(sameSessionContext(identity, { ...identity, workspace: { ...identity.workspace, role: 'admin' } }), false);
  assert.equal(sameSessionContext(identity, { ...identity, workspace: { ...identity.workspace, id: 'other' } }), false);
  assert.equal(sameSessionContext(identity, { ...identity, executionNamespace: null }), false);
  assert.equal(sameSessionContext(identity, null), false);
});

test('dashboard authoring forwards only the authorized workspace catalog route', async t => {
  const calls = [];
  let role = 'owner';
  const upstream = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/api/auth/get-session') {
      res.end(JSON.stringify({ user: { id: 'alice', name: 'Alice' }, session: { userId: 'alice' } }));
    } else if (url.pathname === '/api/v1/workspace') {
      res.end(JSON.stringify({ id: 'alice', name: 'Personal', role }));
    } else if (url.pathname === '/api/hoverseer/catalog') {
      let body = '';
      for await (const chunk of req) body += chunk;
      calls.push({ url: req.url, method: req.method, cookie: req.headers.cookie, origin: req.headers.origin, body });
      if (body && JSON.parse(body).project === 'existing') res.statusCode = 409;
      res.end(JSON.stringify(body ? { message: 'Studio response' } : { mapping: {}, projects: [], etag: 'etag' }));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const target = 'http://127.0.0.1:' + upstream.address().port;
  const studio = 'http://localhost:3002';
  const origin = 'http://localhost:8081';
  const app = await buildServer({
    client: {}, storageDir, catalogFile: defaultCatalog, token: 'test-token', sessionUrl: target,
    workspaceExecutions: new Map([['alice', { namespace: 'workspace-a', catalog: [] }]]),
    workspaceStudioUrls: { 'workspace-a': studio }, workspaceStudioInternalUrls: { 'workspace-a': target },
    publicOrigin: origin,
  });
  t.after(() => app.close());
  const url = '/v1/workspace/authoring';
  const headers = { cookie: 'other=ignore; better-auth.session_token=synthetic', 'x-hitly-workspace-id': 'alice' };
  const payload = { action: 'create', project: 'existing', yaml: '' };
  assert.equal((await app.inject({ url, headers })).statusCode, 200);
  assert.deepEqual(calls[0], { url: '/api/hoverseer/catalog', method: 'GET', cookie: 'better-auth.session_token=synthetic', origin: studio, body: '' });
  assert.equal((await app.inject({ method: 'POST', url, headers: { ...headers, origin }, payload })).statusCode, 409);
  assert.deepEqual(JSON.parse(calls[1].body), payload);
  assert.equal((await app.inject({ method: 'POST', url, headers: { ...headers, origin: studio }, payload })).statusCode, 403);
  assert.equal((await app.inject({ url, headers: { ...headers, 'x-hitly-workspace-id': 'bob' } })).statusCode, 403);
  assert.equal((await app.inject({ url, headers: auth })).statusCode, 403);
  role = 'member';
  assert.equal((await app.inject({ url, headers })).statusCode, 403);
  assert.equal(calls.length, 2);
});

test('release version agrees with both shipped package manifests and lockfiles', async () => {
  const version = (await readFile(new URL('../VERSION', import.meta.url), 'utf8')).trim();
  assert.match(version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  for (const dir of ['api', 'cruncher']) {
    const pkg = JSON.parse(await readFile(new URL('../' + dir + '/package.json', import.meta.url), 'utf8'));
    const lock = JSON.parse(await readFile(new URL('../' + dir + '/package-lock.json', import.meta.url), 'utf8'));
    assert.equal(pkg.version, version);
    assert.equal(lock.version, version);
    assert.equal(lock.packages[''].version, version);
  }
});
