import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { parseEnv } from 'node:util';
import { validateHitlyBinding } from '../integrations/hitly/client.mjs';
import { AgentCard, Role, TaskState } from '@a2a-js/sdk';
import { ClientFactory, RestTransportFactory } from '@a2a-js/sdk/client';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chromium } from 'playwright';
import { createJourneyCapture } from '../tests/smoke/journey.mjs';
import { configureInfisicalServer, provisionInfisical } from '../tests/smoke/infisical.mjs';

const exec = promisify(execFile);
const api = 'http://localhost:8081';
const releaseVersion = 'v' + (await readFile(new URL('../VERSION', import.meta.url), 'utf8')).trim();
const studio = 'http://localhost:3000';
const hitly = 'http://localhost:3001';
const artifacts = 'smoke-artifacts';

async function eventually(label, action, timeout = 120_000) {
  const end = Date.now() + timeout;
  let last;
  do {
    try {
      const result = await action();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await sleep(1000);
  } while (Date.now() < end);
  throw new Error(label + ' did not become ready', { cause: last });
}

async function json(url, options = {}, expected = 200) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
  assert.equal(response.status, expected, new URL(url).pathname + ' HTTP status');
  return response.json();
}

function post(body, headers = {}) {
  return { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

async function compose(...args) {
  await exec('docker', ['compose', ...args], { timeout: 180_000, maxBuffer: 2 * 1024 * 1024 });
}

// Homepage may serve the HTML shell before its client has rendered the cards.
async function waitForHomepage(page, credentialsEnabled) {
  await eventually('Rendered Homepage (credentials ' + (credentialsEnabled ? 'enabled' : 'disabled') + ')', async () => {
    await page.goto('http://localhost:8082/', { waitUntil: 'networkidle' });
    const workspace = page.locator('a[href="' + api + '/"], a[href="' + api + '"]');
    const approval = page.locator('a[href="' + hitly + '/"], a[href="' + hitly + '"]');
    const credentials = page.locator('a[href="http://localhost:8084"], a[href="http://localhost:8084/"]');
    const body = await page.locator('body').innerText();
    const versionHeader = page.locator('.information-widget-greeting').getByText('Hoverseer ' + releaseVersion, { exact: true });
    if (!await versionHeader.isVisible()) return false;
    if (!await workspace.first().isVisible() || !await approval.first().isVisible()
      || !body.includes('Open workspace') || !body.includes('Review approvals')
      || !body.includes('Administration and integration') || !body.includes('Workflow API')) return false;
    if (credentialsEnabled) return await credentials.first().isVisible() && body.includes('Credentials');
    return await credentials.count() === 0;
  });
  // Wait for font/layout and two paint opportunities after visible content.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function ready() {
  for (const [label, url] of [
    ['Homepage', 'http://localhost:8082/'],
    ['Studio', studio + '/api/workflows'],
    ['HITLy', hitly + '/api/v1/health'],
    ['Temporal UI', 'http://localhost:8233/'],
    ['API', api + '/v1/workflows'],
  ]) {
    await eventually(label, async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      return response.ok;
    }, 240_000);
    console.log(label + ' ready');
  }
}

test('real Hoverseer stack', { timeout: 15 * 60_000 }, async t => {
  process.loadEnvFile('.env');
  assert.ok(process.env.HOVERSEER_API_TOKEN, 'Run ./hoverseer init first');
  const auth = { authorization: 'Bearer ' + process.env.HOVERSEER_API_TOKEN };
  await mkdir(artifacts + '/screenshots', { recursive: true });
  const capture = createJourneyCapture(artifacts + '/journey');
  const results = [];
  t.after(async () => {
    await writeFile(artifacts + '/workflow-results.json', JSON.stringify(results, null, 2) + '\n');
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);

  const start = (name, input, key = randomUUID()) => json(api + '/v1/workflows/' + name + '/runs', post(input, {
    ...auth, 'idempotency-key': key,
  }), 202);
  const status = (run, headers = auth) => json(api + run.statusUrl, { headers });
  const complete = async (label, run, expected, headers = auth) => {
    const value = await eventually(label, async () => {
      const current = await status(run, headers);
      return current.status === 'RUNNING' ? null : current;
    });
    assert.equal(value.status, 'COMPLETED', label);
    if (expected) assert.equal(value.result?.status, expected, label);
    results.push({ label, workflowId: run.workflowId, status: value.status, result: value.result });
    return value;
  };

  await ready();
  console.log('Checking initial HITLy account and safe startup rerun');
  assert.equal(process.env.HITLY_ADMIN_BOOTSTRAP, '0', 'Initial account setup completed');
  const adminEmail = process.env.HITLY_ADMIN_EMAIL;
  const adminPassword = process.env.HITLY_ADMIN_PASSWORD;
  assert.ok(adminEmail && adminPassword, 'Generated initial account credentials');
  async function initialLogin(password) {
    return fetch(hitly + '/api/auth/sign-in/email', {
      ...post({ email: adminEmail, password }, { origin: hitly }),
      signal: AbortSignal.timeout(60_000),
    });
  }
  async function initialIdentity() {
    const response = await initialLogin(adminPassword);
    assert.ok(response.ok, 'Initial HITLy account can sign in');
    const token = response.headers.get('set-auth-token') ?? (await response.json()).token;
    assert.ok(token, 'Initial account session');
    const headers = { authorization: 'Bearer ' + token };
    const identity = await json(api + '/v1/me', { headers });
    assert.equal(identity.kind, 'user');
    assert.equal(identity.workspace.role, 'owner');
    return { identity, headers };
  }
  const initialAdmin = await initialIdentity();
  assert.ok(!(await initialLogin(randomUUID())).ok, 'Wrong initial account password is rejected');
  await exec('./hoverseer', ['docker', 'up'], { timeout: 240_000, maxBuffer: 2 * 1024 * 1024 });
  await ready();
  const afterRestart = await initialIdentity();
  assert.equal(afterRestart.identity.id, initialAdmin.identity.id);
  assert.equal(afterRestart.identity.workspace.id, initialAdmin.identity.workspace.id);
  assert.ok(/^HITLY_ADMIN_BOOTSTRAP=0$/m.test(await readFile('.env', 'utf8')), 'Bootstrap remains completed');

  console.log('Checking automatic approval provisioning and real Temporal resume');
  const bootstrapProject = process.env.HITLY_PROJECT_ID;
  const bootstrapKey = process.env.HITLY_API_KEY;
  assert.ok(bootstrapProject && bootstrapKey, 'Bootstrap saved both approval credentials');
  assert.equal(process.env.HITLY_PROJECT_BOOTSTRAP, '0', 'Project bootstrap completed');
  const bootstrapEnv = await readFile('.env', 'utf8');
  assert.ok(bootstrapEnv.includes('HITLY_PROJECT_ID=' + bootstrapProject + '\n') &&
    bootstrapEnv.includes('HITLY_API_KEY=' + bootstrapKey + '\n'), 'Restart preserves both credentials');
  const bootProjects = await json(hitly + '/api/v1/projects', { headers: afterRestart.headers });
  assert.equal(bootProjects.projects.filter(p => p.name === 'Hoverseer approvals' && p.id === bootstrapProject).length, 1);
  assert.equal(bootProjects.projects.filter(p => p.name === 'Hoverseer approvals').length, 1);
  const createProjectBody = { name: 'Unauthorized', plugin: 'temporal' };
  assert.equal((await fetch(hitly + '/api/v1/projects', post(createProjectBody))).status, 401);
  assert.equal((await fetch(hitly + '/api/v1/projects/' + bootstrapProject + '/api-keys', post({},
    { authorization: 'Bearer ' + bootstrapKey }))).status, 401);
  assert.equal((await fetch(hitly + '/api/v1/projects', post(createProjectBody,
    { ...afterRestart.headers, 'x-hitly-workspace-id': 'ws-forged' }))).status, 403);
  const bootRun = await start('article-review', { headline: 'Bootstrap smoke', draft: 'Initial approval.' });
  const bootApproval = await eventually('Automatically provisioned HITLy approval', async () => {
    const response = await fetch(hitly + '/api/v1/approvals/by-run-id?plugin=temporal&runId=' + encodeURIComponent(bootRun.workflowId),
      { headers: { authorization: 'Bearer ' + bootstrapKey }, signal: AbortSignal.timeout(15_000) });
    if (response.status === 404) return null;
    assert.equal(response.status, 200);
    return response.json();
  });
  const bootDecision = await json(hitly + '/api/v1/approvals/' + bootApproval.id + '/decide',
    post({ decision: 'accept' }, { ...afterRestart.headers, origin: hitly }));
  assert.ok(!bootDecision.resumeError, 'Automatically configured project resumes Temporal');
  await complete('automatic approval provisioning', bootRun, 'ready_to_publish');

  console.log('Checking Homepage, Studio and public workflow catalog');
  await page.goto('http://localhost:8082/', { waitUntil: 'domcontentloaded' });
  try {
    for (const target of [studio, hitly, api + '/workflows', 'http://localhost:8233']) {
      const links = page.locator('a[href="' + target + '"], a[href="' + target + '/"]');
      await links.first().waitFor({ state: 'attached', timeout: 30_000 });
    }
    assert.equal(await page.locator('a[href*="localhost:8084"]').count(), 0);
  } finally {
    await page.screenshot({ path: artifacts + '/screenshots/homepage.png', fullPage: true });
    console.log('Homepage title:', await page.title());
    console.log('Homepage body:', (await page.locator('body').innerText()).slice(0, 1000));
  }
  await page.goto(studio + '/workflows/article-review', { waitUntil: 'domcontentloaded' });
  await page.locator('body').waitFor();
  await page.screenshot({ path: artifacts + '/screenshots/studio.png', fullPage: true });
  const catalog = await json(api + '/v1/workflows');
  assert.ok(catalog.some(item => item.name === 'refund-review'));
  assert.ok(catalog.some(item => item.name === 'article-review'));
  const spec = await json(api + '/openapi.json');
  assert.ok(spec.paths['/v1/workflows/refund-review/runs'].post);
  const refund = { orderId: 'smoke-refund', amountCents: 5000 };
  const denied = await fetch(api + '/v1/workflows/refund-review/runs', post(refund));
  assert.equal(denied.status, 401);

  console.log('Checking REST, idempotency and actual Zigflow execution');
  const key = randomUUID();
  const run = await start('refund-review', refund, key);
  assert.deepEqual(await start('refund-review', refund, key), run);
  await complete('automatic refund', run, 'auto_approved');
  assert.equal((await fetch(api + run.statusUrl)).status, 401);

  console.log('Checking individual HITLy identities');
  await page.goto(api + '/workflows', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: 'Sign in with HITLy' }).waitFor();
  assert.equal(await page.locator('#workspace').isVisible(), false);
  assert.equal((await fetch(api + '/v1/me')).status, 401);
  assert.equal((await fetch(api + '/v1/me', { headers: { authorization: 'Bearer invalid-session' } })).status, 401);
  async function register(ctx, name, email) {
    const password = 'Smoke-' + randomUUID();
    const unconfirmed = await ctx.request.post(hitly + '/api/auth/sign-up/email', {
      headers: { origin: hitly }, data: { name, email, password },
    });
    assert.equal(unconfirmed.status(), 400, 'HITLy requires age confirmation');
    const response = await ctx.request.post(hitly + '/api/auth/sign-up/email', {
      headers: { origin: hitly },
      data: { name, email, password, ageConfirmed: true },
    });
    assert.ok(response.ok(), 'HITLy signup: HTTP ' + response.status());
    const token = response.headers()['set-auth-token'] ?? (await response.json()).token;
    if (typeof token !== 'string' || !token) throw new Error('HITLy did not issue a session token');
    const who = await ctx.request.get(api + '/v1/me');
    assert.equal(who.status(), 200);
    const identity = await who.json();
    assert.equal(identity.name, name);
    assert.equal(identity.kind, 'user');
    const headers = { authorization: 'Bearer ' + token };
    const bearer = await fetch(api + '/v1/me', { headers });
    assert.equal(bearer.status, 200);
    assert.equal((await bearer.json()).id, identity.id);
    assert.ok(identity.workspace?.id, 'Personal HITLy workspace');
    assert.equal(identity.workspace.role, 'owner');
    return { identity, password, headers: { ...headers, 'x-hitly-workspace-id': identity.workspace.id } };
  }
  const alice = await register(context, 'CI Alice', 'ci-alice@example.com');
  const bobContext = await browser.newContext();
  t.after(() => bobContext.close());
  const bob = await register(bobContext, 'CI Bob', 'ci-bob@example.com');
  assert.notEqual(alice.identity.id, bob.identity.id);
  assert.notEqual(alice.identity.workspace.id, bob.identity.workspace.id);
  // The initial owner is an ordinary HITLy workspace owner, not a global administrator.
  assert.equal((await fetch(api + '/v1/me', { headers: {
    ...afterRestart.headers, 'x-hitly-workspace-id': alice.identity.workspace.id,
  } })).status, 403);
  assert.equal((await fetch(api + '/v1/me', { headers: {
    ...alice.headers, 'x-hitly-workspace-id': initialAdmin.identity.workspace.id,
  } })).status, 403);
  assert.equal((await fetch(hitly + '/api/v1/projects/' + bootstrapProject + '/api-keys',
    post({}, alice.headers))).status, 404);
  console.log('Checking live personal and shared workspace memberships');
  const teamContext = await browser.newContext();
  t.after(() => teamContext.close());
  const team = await register(teamContext, 'CI Team', 'ci-team@example.com');
  const teamId = team.identity.workspace.id;
  const teamPage = await teamContext.newPage();
  teamPage.setDefaultTimeout(60_000);
  await teamPage.goto(hitly + '/settings/team', { waitUntil: 'networkidle' });
  // HITLy itself adds existing accounts to a workspace; no test SQL or mock grants.
  for (const email of ['ci-alice@example.com', 'ci-bob@example.com']) {
    await teamPage.getByPlaceholder('Invite email').fill(email);
    await teamPage.getByRole('button', { name: 'Invite', exact: true }).click();
    await teamPage.locator('li').filter({ hasText: email }).waitFor();
  }
  await capture(teamPage, 'workspace-admin/01-memberships', '01. HITLy workspace owner manages team memberships and invitations.');
  const inWorkspace = (user, id) => ({ ...user.headers, 'x-hitly-workspace-id': id });
  const who = headers => fetch(api + '/v1/me', { headers });
  for (const user of [alice, bob]) {
    const member = await who(inWorkspace(user, teamId));
    assert.equal(member.status, 200);
    const identity = await member.json();
    assert.equal(identity.workspace.id, teamId);
    assert.equal(identity.workspace.role, 'member');
    assert.equal((await who(inWorkspace(user, 'ws-forged'))).status, 403);
  }
  assert.equal((await who(inWorkspace(alice, bob.identity.workspace.id))).status, 403);
  assert.equal((await who(inWorkspace(bob, alice.identity.workspace.id))).status, 403);
  assert.equal((await fetch(api + '/v1/workflows/refund-review/runs',
    post(refund, inWorkspace(alice, bob.identity.workspace.id)))).status, 403);
  assert.equal((await fetch(api + '/mcp', { headers: inWorkspace(alice, bob.identity.workspace.id) })).status, 403);
  assert.equal((await fetch(api + '/a2a/tasks/' + run.workflowId, {
    headers: { ...inWorkspace(alice, bob.identity.workspace.id), 'A2A-Version': '1.0' },
  })).status, 403);

  // Real native HITLy workspace switching; Hoverseer reflects the selected workspace.
  await page.goto(hitly + '/inbox', { waitUntil: 'networkidle' });
  const switcher = page.getByRole('combobox', { name: 'Workspace', exact: true });
  await switcher.locator('option[value="' + teamId + '"]').waitFor({ state: 'attached' });
  await switcher.selectOption(teamId);
  await eventually('HITLy selected team', async () => {
    const r = await context.request.get(api + '/v1/me');
    return r.ok() && (await r.json()).workspace.id === teamId;
  });
  await page.goto(api + '/workflows', { waitUntil: 'domcontentloaded' });
  await page.locator('#workspace-name').filter({ hasText: team.identity.workspace.name }).waitFor();
  await page.locator('#execution-context').filter({ hasText: 'Shared / legacy mode' }).waitFor();
  assert.equal(await page.locator('header #hoverseer-version').innerText(), releaseVersion);
  await page.locator('#catalog .workflow-choice').first().waitFor();
  assert.equal(await page.locator('#author-actions').isVisible(), false);
  await capture(page, 'operator/00-legacy-mode', '00. Shared legacy mode explains that workspace publication is not available.');
  await page.screenshot({ path: artifacts + '/screenshots/shared-workspace.png', fullPage: true });
  await page.goto(hitly + '/inbox', { waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: 'Workspace', exact: true }).selectOption(alice.identity.workspace.id);
  await eventually('HITLy selected personal workspace', async () => {
    const r = await context.request.get(api + '/v1/me');
    return r.ok() && (await r.json()).workspace.id === alice.identity.workspace.id;
  });

  const teamKey = randomUUID();
  const personal = await json(api + '/v1/workflows/refund-review/runs', post(refund, {
    ...alice.headers, 'idempotency-key': teamKey,
  }), 202);
  const shared = await json(api + '/v1/workflows/refund-review/runs', post(refund, {
    ...inWorkspace(alice, teamId), 'idempotency-key': teamKey,
  }), 202);
  assert.notEqual(personal.workflowId, shared.workflowId);
  assert.equal((await fetch(api + shared.statusUrl, { headers: alice.headers })).status, 404);
  assert.equal((await fetch(api + shared.statusUrl, { headers: inWorkspace(alice, teamId) })).status, 200);
  assert.equal((await fetch(api + shared.statusUrl, { headers: inWorkspace(bob, teamId) })).status, 404);
  await complete('team context execution', shared, 'auto_approved');

  const bobTeam = await json(api + '/v1/workflows/refund-review/runs', post(refund, inWorkspace(bob, teamId)), 202);
  await complete('Bob team context execution', bobTeam, 'auto_approved');
  // Removing membership in HITLy must revoke access on the very next request.
  await teamPage.locator('li').filter({ hasText: 'ci-bob@example.com' })
    .getByRole('button', { name: 'Remove', exact: true }).click();
  await teamPage.locator('li').filter({ hasText: 'ci-bob@example.com' }).waitFor({ state: 'detached' });
  assert.equal((await who(inWorkspace(bob, teamId))).status, 403);
  assert.equal((await fetch(api + bobTeam.statusUrl, { headers: inWorkspace(bob, teamId) })).status, 403);
  assert.equal((await who(bob.headers)).status, 200);
  const retryKey = randomUUID();
  const aliceRun = await json(api + '/v1/workflows/refund-review/runs', post(refund, {
    ...alice.headers, 'idempotency-key': retryKey,
  }), 202);
  const bobRun = await json(api + '/v1/workflows/refund-review/runs', post(refund, {
    ...bob.headers, 'idempotency-key': retryKey,
  }), 202);
  assert.notEqual(aliceRun.workflowId, bobRun.workflowId);
  assert.equal((await fetch(api + aliceRun.statusUrl, { headers: bob.headers })).status, 404);
  assert.equal((await fetch(api + bobRun.statusUrl, { headers: alice.headers })).status, 404);
  assert.equal((await fetch(api + run.statusUrl, { headers: alice.headers })).status, 404);
  assert.equal((await context.request.get(api + aliceRun.statusUrl)).status(), 200);
  assert.equal((await bobContext.request.get(api + aliceRun.statusUrl)).status(), 404);
  assert.equal((await context.request.post(api + '/v1/workflows/refund-review/runs', {
    data: refund, headers: { origin: hitly },
  })).status(), 403);
  const forged = await context.request.get(api + '/v1/me', { headers: { authorization: 'Bearer invalid-session' } });
  assert.equal(forged.status(), 401);
  await complete('Alice private execution', aliceRun, 'auto_approved');
  await complete('Bob private execution', bobRun, 'auto_approved');

  console.log('Checking Workflows browser page');
  await page.goto(api + '/workflows', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Refund review', exact: true }).click();
  await page.locator('#fields input').nth(0).fill('smoke-browser');
  await page.locator('#fields input').nth(1).fill('5000');
  await page.getByText('Signed in as CI Alice', { exact: true }).waitFor();
  await page.locator('#start').click();
  await page.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor({ timeout: 120_000 });
  assert.match(await page.locator('#run-result').innerText(), /auto_approved/);
  await page.screenshot({ path: artifacts + '/screenshots/workflows.png', fullPage: true });

  console.log('Checking actual Cruncher shell execution');
  const { stdout } = await exec('docker', [
    'compose', 'exec', '-T', 'temporal', 'temporal', 'workflow', 'execute',
    '--type', 'shellExample', '--task-queue', 'shellExample', '--workflow-id', 'smoke-shell-' + randomUUID(),
    '--input', JSON.stringify({ message: 'smoke-shell-output' }),
  ], { timeout: 120_000, maxBuffer: 1024 * 1024 });
  assert.match(stdout, /smoke-shell-output/);
  results.push({ label: 'shell', status: 'COMPLETED' });

  console.log('Checking MCP against the running server');
  const mcp = new Client({ name: 'hoverseer-smoke', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', api), {
    requestInit: { headers: alice.headers },
  }));
  try {
    assert.ok((await mcp.listTools()).tools.some(tool => tool.name === 'start_refund_review'));
    const started = await mcp.callTool({ name: 'start_refund_review', arguments: refund });
    assert.ok(!started.isError && started.structuredContent?.workflowId);
    const finished = await eventually('MCP refund', async () => {
      const response = await mcp.callTool({ name: 'get_run', arguments: { workflowId: started.structuredContent.workflowId } });
      assert.ok(!response.isError);
      return response.structuredContent.status === 'RUNNING' ? null : response.structuredContent;
    });
    assert.equal(finished.status, 'COMPLETED');
    assert.equal(finished.result.status, 'auto_approved');
    results.push({ label: 'MCP', status: finished.status });
  } finally {
    await mcp.close();
  }

  console.log('Checking A2A against the running server');
  const card = await json(api + '/.well-known/agent-card.json');
  assert.ok(card.skills.some(skill => skill.id === 'refund-review'));
  const transport = new RestTransportFactory({
    fetchImpl(url, init) {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', alice.headers.authorization);
      return fetch(url, { ...init, headers });
    },
  });
  const a2a = await new ClientFactory({ transports: [transport] }).createFromAgentCard(AgentCard.fromJSON(card));
  const task = await a2a.sendMessage({
    message: {
      messageId: randomUUID(), role: Role.ROLE_USER,
      parts: [{ content: { $case: 'data', value: { workflow: 'refund-review', input: refund } } }],
    },
    configuration: { returnImmediately: true },
  });
  const taskResult = await eventually('A2A refund', async () => {
    const current = await a2a.getTask({ id: task.id });
    return current.status.state === TaskState.TASK_STATE_COMPLETED ? current : null;
  });
  assert.equal(taskResult.artifacts[0].parts[0].content.value.status, 'auto_approved');
  results.push({ label: 'A2A', status: 'COMPLETED' });
  assert.equal((await fetch(api + '/a2a/tasks/' + task.id, {
    headers: { ...bob.headers, 'A2A-Version': '1.0' },
  })).status, 404);
  const bobMcp = new Client({ name: 'hoverseer-smoke-bob', version: '1.0.0' });
  await bobMcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', api), { requestInit: { headers: bob.headers } }));
  try {
    const deniedRun = await bobMcp.callTool({ name: 'get_run', arguments: { workflowId: aliceRun.workflowId } });
    assert.equal(deniedRun.isError, true);
    assert.equal(deniedRun.structuredContent.status, 404);
  } finally {
    await bobMcp.close();
  }
  // Use the same server-side revocation endpoint and JSON body as HITLy's own browser UI.
  const signedOut = await bobContext.request.post(hitly + '/api/session/sign-out', {
    headers: { origin: hitly }, data: {},
  });
  assert.equal(signedOut.status(), 200, 'HITLy sign-out HTTP status');
  assert.equal((await signedOut.json()).ok, true);
  assert.equal((await bobContext.request.get(api + '/v1/me')).status(), 401);
  assert.equal((await fetch(api + '/v1/me', { headers: bob.headers })).status, 401);

  console.log('Provisioning a real local HITLy reviewer and Temporal project');
  await page.goto(hitly + '/projects', { waitUntil: 'networkidle' });
  const newProject = page.getByRole('button', { name: 'New project', exact: true });
  const projectDialog = page.getByRole('dialog');
  // Next.js can render the button before its React click handler is hydrated.
  // Retry only opening the dialog (no server-side mutation), never creation.
  try {
    await eventually('HITLy project dialog', async () => {
      if (await projectDialog.isVisible()) return true;
      await newProject.click({ timeout: 5000 });
      return projectDialog.isVisible();
    }, 30_000);
  } catch (error) {
    await page.screenshot({ path: artifacts + '/screenshots/hitly-project-dialog-failure.png', fullPage: true });
    throw error;
  }
  await page.locator('dialog input[name="name"]').fill('Hoverseer smoke');
  await page.locator('dialog select[name="plugin"]').selectOption('temporal');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.waitForURL(/\/projects\/[^/]+\/config/);
  await page.waitForLoadState('networkidle');
  const projectId = new URL(page.url()).pathname.split('/')[2];
  const config = await context.request.patch(hitly + '/api/v1/projects/' + projectId + '/config', {
    headers: { origin: hitly },
    data: { name: 'Hoverseer smoke', address: 'temporal:7233', baseUrl: 'temporal:7233', namespace: 'default', taskQueue: 'articleReview', sla: '10' },
  });
  assert.ok(config.ok(), 'HITLy configuration: HTTP ' + config.status());
  await page.getByRole('button', { name: 'Create key', exact: true }).click();
  const keyNotice = page.getByText('Copy now — this is shown once:', { exact: false });
  await keyNotice.waitFor();
  const apiKey = (await keyNotice.innerText()).match(/hitly_[A-Za-z0-9_-]+/)?.[0];
  assert.ok(apiKey, 'HITLy project API key was created');
  // Never save the key screen, session cookies or HTTP traces as artifacts.
  await page.goto(hitly + '/projects', { waitUntil: 'domcontentloaded' });
  const env = await readFile('.env', 'utf8');
  await writeFile('.env', env.replace(/^HITLY_PROJECT_ID=.*$/m, 'HITLY_PROJECT_ID=' + projectId)
    .replace(/^HITLY_API_KEY=.*$/m, 'HITLY_API_KEY=' + apiKey), { mode: 0o600 });
  process.env.HITLY_PROJECT_ID = projectId;
  process.env.HITLY_API_KEY = apiKey;
  await compose('up', '-d', '--no-deps', '--force-recreate', 'cruncher', 'approval-gateway');

  async function review(decision, restart = false) {
    const run = await start('article-review', { headline: 'CI ' + decision, draft: 'A smoke test article.' });
    const approval = await eventually('HITLy approval ' + decision, async () => {
      const response = await fetch(hitly + '/api/v1/approvals/by-run-id?plugin=temporal&runId=' + encodeURIComponent(run.workflowId), {
        headers: { authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 404) return null;
      assert.equal(response.status, 200);
      return response.json();
    });
    assert.equal((await status(run)).status, 'RUNNING');
    if (restart) {
      await compose('restart', 'zigflow', 'cruncher');
      assert.equal((await status(run)).status, 'RUNNING');
    }
    await page.goto(hitly + '/inbox', { waitUntil: 'networkidle' });
    await page.screenshot({ path: artifacts + '/screenshots/inbox-' + decision + '.png', fullPage: true });
    await page.goto(hitly + '/inbox/' + approval.id, { waitUntil: 'networkidle' });
    await page.getByText('Review article draft', { exact: true }).first().waitFor();
    await page.screenshot({ path: artifacts + '/screenshots/approval-pending-' + decision + '.png', fullPage: true });
    const response = await context.request.post(hitly + '/api/v1/approvals/' + approval.id + '/decide', {
      headers: { origin: hitly },
      data: { decision, ...(decision === 'reject' && { reason: 'CI rejection' }) },
    });
    assert.ok(response.ok(), 'HITLy decision: HTTP ' + response.status());
    const body = await response.json();
    assert.ok(!body.resumeError, 'HITLy must actually resume Temporal');
    await complete('approval ' + decision, run, decision === 'accept' ? 'ready_to_publish' : 'changes_requested');
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Decision', exact: true }).waitFor();
    await page.screenshot({ path: artifacts + '/screenshots/approval-decided-' + decision + '.png', fullPage: true });
    if (decision === 'accept') {
      const adminPage = await context.newPage();
      await adminPage.goto('http://localhost:8233/namespaces/default/workflows/' + run.workflowId + '/' + run.runId + '/history', { waitUntil: 'networkidle' });
      await eventually('Temporal history visible', async () => (await adminPage.locator('body').innerText()).includes(run.workflowId));
      await adminPage.screenshot({ path: artifacts + '/screenshots/temporal-admin-history.png', fullPage: true });
      await adminPage.close();
    }
  }

  console.log('Checking real approval acceptance after worker restart');
  await review('accept', true);
  console.log('Checking real approval rejection');
  await review('reject');

  console.log('Checking Studio save, reopen and workflow reload');
  const path = studio + '/api/workflows/refund-review';
  const definition = await json(path);
  definition.document.title = 'Refund review smoke edit';
  await json(path, { ...post(definition), method: 'PUT' });
  assert.equal((await json(path)).document.title, definition.document.title);
  await compose('restart', 'zigflow', 'api');
  await eventually('reloaded API catalog', async () => {
    const entries = await json(api + '/v1/workflows');
    return entries.some(item => item.name === 'refund-review' && item.title === definition.document.title);
  });
  await complete('refund after Studio save and reload', await start('refund-review', refund), 'auto_approved');

  console.log('Checking authenticated canonical workspace provisioning');
  const generatedId = initialAdmin.identity.workspace.id;
  const generatedNamespace = generatedId.replace('_', '-');
  const addWorkspace = (email, password) => spawnSync('./hoverseer', ['docker', 'workspace', 'add', generatedId], {
    input: email + '\n' + password + '\n', encoding: 'utf8', timeout: 240_000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(addWorkspace('ci-alice@example.com', alice.password).status, 1, 'Non-member provisioning denied');
  assert.equal(addWorkspace(adminEmail, adminPassword).status, 0, 'Workspace owner provisions resources');
  const generatedSecretPath = '.workspaces/' + generatedNamespace + '.env';
  const generatedSecret = await readFile(generatedSecretPath, 'utf8');
  const generatedCredentials = parseEnv(generatedSecret);
  assert.ok(generatedCredentials.HITLY_PROJECT_ID && generatedCredentials.HITLY_API_KEY, 'Workspace credentials saved');
  assert.equal(addWorkspace(adminEmail, adminPassword).status, 0, 'Repeat provisioning succeeds');
  assert.ok((await readFile(generatedSecretPath, 'utf8')) === generatedSecret, 'Repeat provisioning preserves credentials');
  assert.deepEqual(JSON.parse(await readFile('.workspaces/ids.json', 'utf8')), [generatedId]);
  const inventory = await exec('./hoverseer', ['docker', 'workspace', 'list']);
  assert.ok(inventory.stdout.includes(generatedId) && inventory.stdout.includes(generatedNamespace));
  await eventually('Generated workspace operator check', async () => {
    try {
      const checked = await exec('./hoverseer', ['docker', 'workspace', 'check', generatedId], { timeout: 60_000 });
      return checked.stdout.includes('HITLy approval binding: verified');
    } catch { return false; }
  });
  assert.ok(!(await exec('./hoverseer', ['docker', 'workspace', 'status', generatedId])).stdout.includes('HITLY_API_KEY'));
  const generatedHeaders = { ...afterRestart.headers, 'x-hitly-workspace-id': generatedId };
  await eventually('Generated workspace API', async () => {
    const response = await fetch(api + '/v1/me', { headers: generatedHeaders });
    return response.ok && (await response.json()).executionNamespace === generatedNamespace;
  });
  // Studio authorization deliberately uses a browser session cookie, not a bearer token.
  assert.equal((await context.request.get(api + '/v1/studio-access/' + generatedNamespace)).status(), 403);
  const bindingOptions = {
    url: hitly, projectId: generatedCredentials.HITLY_PROJECT_ID, apiKey: generatedCredentials.HITLY_API_KEY,
    workspaceId: generatedId, namespace: generatedNamespace,
  };
  await validateHitlyBinding(bindingOptions);
  assert.equal((await fetch(hitly + '/api/v1/projects/' + bindingOptions.projectId + '/binding')).status, 401);
  assert.equal((await fetch(hitly + '/api/v1/projects/' + bindingOptions.projectId + '/binding', {
    headers: { authorization: 'Bearer ' + apiKey },
  })).status, 401);
  await assert.rejects(validateHitlyBinding({ ...bindingOptions, projectId, apiKey }), /binding could not be verified/);
  const generatedRun = await json(api + '/v1/workflows/article-review/runs', post({
    headline: 'Generated workspace', draft: 'Canonical approval.',
  }, { ...generatedHeaders, 'idempotency-key': randomUUID() }), 202);
  const generatedApproval = await eventually('Generated workspace approval', async () => {
    const response = await fetch(hitly + '/api/v1/approvals/by-run-id?plugin=temporal&runId=' + encodeURIComponent(generatedRun.workflowId), {
      headers: { authorization: 'Bearer ' + bindingOptions.apiKey }, signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return null;
    assert.equal(response.status, 200);
    return response.json();
  });
  const generatedDecision = await json(hitly + '/api/v1/approvals/' + generatedApproval.id + '/decide',
    post({ decision: 'accept' }, { ...generatedHeaders, origin: hitly }));
  assert.ok(!generatedDecision.resumeError, 'Generated workspace approval resumes Temporal');
  await complete('generated workspace approval', generatedRun, 'ready_to_publish', generatedHeaders);
  // Only the disposable smoke deployment switches back to exercise the legacy overlay.
  await compose('-f', 'compose.yaml', '-f', '.workspaces/compose.yaml', 'rm', '-sf',
    'studio-' + generatedNamespace, 'zigflow-' + generatedNamespace, 'cruncher-' + generatedNamespace);
  await unlink('.workspaces/ids.json');
  await compose('up', '-d', '--no-deps', 'temporal', 'api', 'studio', 'dashboard');
  await ready();

  console.log('Checking optional static workspace execution deployment');
  // Provision resources only in this disposable test, using the same manual
  // commands and Compose overlay documented for administrators.
  const namespaces = {
    [alice.identity.workspace.id]: 'workspace-a',
    [bob.identity.workspace.id]: 'workspace-b',
    [teamId]: 'workspace-team',
  };
  for (const namespace of Object.values(namespaces)) {
    await compose('exec', '-T', 'temporal', 'temporal', 'operator', 'namespace', 'create', '--namespace', namespace);
    await mkdir('workspace-data/' + namespace, { recursive: true });
    await cp('workflows', 'workspace-data/' + namespace, { recursive: true });
  }
  const bobCatalogFile = 'workspace-data/workspace-b/catalog.yaml';
  await writeFile(bobCatalogFile, (await readFile(bobCatalogFile, 'utf8')) + 'private-shell: shell-example\n');
  // Different YAML implementations make a namespace-routing error observable.
  for (const namespace of Object.values(namespaces)) {
    const file = 'workspace-data/' + namespace + '/refund-review/workflow.yaml';
    const source = await readFile(file, 'utf8');
    assert.ok(source.includes('auto_approved'));
    await writeFile(file, source.replaceAll('auto_approved', 'approved-' + namespace));
  }
  const scopedConfig = await context.request.patch(hitly + '/api/v1/projects/' + projectId + '/config', {
    headers: { origin: hitly },
    data: { name: 'Hoverseer smoke', address: 'temporal:7233', baseUrl: 'temporal:7233',
      namespace: 'workspace-a', taskQueue: 'articleReview', sla: '10' },
  });
  assert.ok(scopedConfig.ok(), 'Workspace approval project configuration');
  const workspaceEnv = {
    HOVERSEER_WORKSPACE_NAMESPACES: JSON.stringify(namespaces),
    WORKSPACE_A_HITLY_PROJECT_ID: projectId,
    WORKSPACE_A_HITLY_API_KEY: apiKey,
  };
  await writeFile('.env', (await readFile('.env', 'utf8')) + '\n'
    + Object.entries(workspaceEnv).map(([name, value]) => name + '=' + value).join('\n') + '\n', { mode: 0o600 });
  Object.assign(process.env, workspaceEnv);
  const overlay = ['-f', 'compose.yaml', '-f', 'compose.workspaces.yaml'];
  await exec('sudo', ['chown', '-R', '1000:1000', 'workspace-data']);
  // Explicit one-time operator migration: only published projects enter the
  // immutable worker/API snapshot. Existing pointers are never overwritten.
  for (const ns of Object.values(namespaces)) {
    await exec('./hoverseer', ['docker', 'snapshot', 'init', ns], { timeout: 240_000 });
  }
  // Recreate Temporal too, removing its previously published Web port.
  await compose(...overlay, 'up', '-d', '--no-deps', 'temporal');
  await eventually('Temporal healthy after port removal', async () => {
    await compose('exec', '-T', 'temporal', 'temporal', 'operator', 'cluster', 'health');
    return true;
  });
  await compose(...overlay, 'up', '-d', '--no-deps', 'api', 'studio', 'dashboard',
    'studio-a', 'studio-b', 'studio-team',
    'zigflow-a', 'zigflow-b', 'zigflow-team', 'cruncher-a', 'cruncher-b', 'cruncher-team');
  await eventually('workspace execution API', async () => {
    const r = await fetch(api + '/v1/me', { headers: alice.headers });
    return r.ok && (await r.json()).executionNamespace === 'workspace-a';
  });
  // A fresh user-facing dashboard must not link to raw administrative ports.
  const finalHome = await context.newPage();
  await waitForHomepage(finalHome, false);
  assert.equal(await finalHome.locator('a[href*=":8233"]').count(), 0);
  assert.equal(await finalHome.locator('a[href*=":3000"]').count(), 0);
  await finalHome.screenshot({ path: artifacts + '/screenshots/homepage-multiuser.png', fullPage: true });
  await finalHome.locator('a[href="' + api + '/"], a[href="' + api + '"]').first().waitFor();
  assert.equal(await finalHome.locator('a[href*="localhost:8084"]').count(), 0);
  await capture(finalHome, 'operator/01-shared-homepage', '01. The shared infrastructure launchpad, with raw Temporal and legacy Studio ports hidden.');
  await finalHome.close();
  assert.equal(await fetch('http://localhost:8233/', { signal: AbortSignal.timeout(3000) }).then(() => true).catch(() => false), false);
  const bobLogin = await bobContext.request.post(hitly + '/api/auth/sign-in/email', {
    headers: { origin: hitly },
    data: { email: 'ci-bob@example.com', password: bob.password },
  });
  assert.ok(bobLogin.ok(), 'Bob signs in again');
  const bobToken = bobLogin.headers()['set-auth-token'] ?? (await bobLogin.json()).token;
  assert.ok(bobToken);
  const bobPrivate = { authorization: 'Bearer ' + bobToken, 'x-hitly-workspace-id': bob.identity.workspace.id };
  const teamHeaders = inWorkspace(alice, teamId);
  const mappedStart = (headers, name = 'refund-review', input = refund) =>
    json(api + '/v1/workflows/' + name + '/runs', post(input, headers), 202);
  const bobCatalog = await json(api + '/v1/workspace/workflows', { headers: bobPrivate });
  const privateShell = bobCatalog.find(item => item.name === 'private-shell');
  assert.equal(privateShell.startUrl, '/v1/workspace/workflows/private-shell/runs');
  assert.deepEqual(privateShell.inputSchema.required, ['message']);
  assert.ok(!(await json(api + '/v1/workspace/workflows', { headers: alice.headers })).some(item => item.name === 'private-shell'));
  assert.ok(!(await json(api + '/v1/workflows')).some(item => item.name === 'private-shell'));
  assert.ok(!JSON.stringify(await json(api + '/openapi.json')).includes('private-shell'));
  assert.ok(!JSON.stringify(await json(api + '/.well-known/agent-card.json')).includes('private-shell'));
  assert.equal((await fetch(api + privateShell.startUrl, post({ message: 'denied' }, alice.headers))).status, 404);
  assert.equal((await fetch(api + privateShell.startUrl, post({ message: 'denied' }, auth))).status, 403);
  const privatePage = await bobContext.newPage();
  await privatePage.setViewportSize({ width: 1440, height: 900 });
  await privatePage.goto(api + '/w/' + bob.identity.workspace.id + '/workflows', { waitUntil: 'domcontentloaded' });
  await privatePage.getByRole('button', { name: privateShell.title, exact: true }).click();
  assert.equal(await privatePage.locator('#fields input').count(), 1);
  await privatePage.locator('#fields input').fill('private-workspace-shell');
  await capture(privatePage, 'user/13-private-workflow-input', '13. Bob can run a private workflow with its own message input schema.');
  await privatePage.locator('#start').click();
  await privatePage.locator('#run-result').filter({ hasText: 'private-workspace-shell' }).waitFor({ timeout: 120_000 });
  await privatePage.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor();
  const ownShell = { statusUrl: '/v1/runs/' + await privatePage.locator('#run-id').innerText() };
  assert.match(JSON.stringify((await complete('Independent workspace shell', ownShell, undefined, bobPrivate)).result), /private-workspace-shell/);
  await capture(privatePage, 'user/14-private-workflow-result', '14. The private workflow completes through the authenticated workspace UI.');
  await privatePage.close();
  const mappedAlice = await mappedStart(alice.headers);
  const mappedBob = await mappedStart(bobPrivate);
  const mappedTeam = await mappedStart(teamHeaders);
  await complete('Alice namespace', mappedAlice, 'approved-workspace-a', alice.headers);
  await complete('Bob namespace', mappedBob, 'approved-workspace-b', bobPrivate);
  await complete('Shared namespace (Alice)', mappedTeam, 'approved-workspace-team', teamHeaders);
  const ownerTeamRun = await mappedStart(team.headers);
  await complete('Shared namespace (owner)', ownerTeamRun, 'approved-workspace-team', team.headers);
  const recentTeam = await eventually('Indexed personal runs in shared workspace', async () => {
    const rows = await json(api + '/v1/workspace/runs', { headers: teamHeaders });
    return rows.some(r => r.workflowId === mappedTeam.workflowId) ? rows : null;
  });
  assert.ok(!recentTeam.some(r => [ownerTeamRun.workflowId, mappedAlice.workflowId, mappedBob.workflowId].includes(r.workflowId)));
  assert.equal((await fetch(api + '/v1/workspace/runs', { headers: inWorkspace({ headers: bobPrivate }, teamId) })).status, 403);
  assert.equal((await fetch(api + '/v1/workspace/runs', { headers: auth })).status, 403);
  assert.equal((await fetch(api + mappedAlice.statusUrl, { headers: bobPrivate })).status, 404);
  assert.equal((await fetch(api + mappedAlice.statusUrl, { headers: teamHeaders })).status, 404);
  assert.equal((await fetch(api + mappedAlice.statusUrl, { headers: auth })).status, 404);
  assert.equal((await fetch(api + mappedTeam.statusUrl, { headers: inWorkspace({ headers: bobPrivate }, teamId) })).status, 403);
  for (const [namespace, execution] of [['workspace-a', mappedAlice], ['workspace-b', mappedBob], ['workspace-team', mappedTeam]]) {
    await compose('exec', '-T', 'temporal', 'temporal', 'workflow', 'describe', '--namespace', namespace, '--workflow-id', execution.workflowId);
    // The same IDs must not exist in the legacy namespace or any other workspace.
    for (const other of ['default', ...Object.values(namespaces)].filter(n => n !== namespace)) {
      await assert.rejects(exec('docker', ['compose', 'exec', '-T', 'temporal', 'temporal', 'workflow', 'describe',
        '--namespace', other, '--workflow-id', execution.workflowId], { timeout: 15_000 }));
    }
    // Only Bob published this shell in his workspace catalog. Unpublished
    // shell projects in Alice/team are deliberately absent from Zigflow's
    // deployed snapshot, even though their drafts are saved in Studio.
    if (namespace === 'workspace-b') {
      const shell = await exec('docker', ['compose', 'exec', '-T', 'temporal', 'temporal', 'workflow', 'execute',
        '--namespace', namespace, '--type', 'shellExample', '--task-queue', 'shellExample',
        '--workflow-id', 'scoped-shell-' + randomUUID(), '--input', JSON.stringify({ message: 'shell-' + namespace })],
      { timeout: 120_000, maxBuffer: 1024 * 1024 });
      assert.match(shell.stdout, new RegExp('shell-' + namespace));
    }
  }
  // A contiguous user journey from an unauthenticated bookmark to the same
  // completed approval run, using a fresh browser session and real services.
  const tourContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  t.after(() => tourContext.close());
  const tourPage = await tourContext.newPage();
  tourPage.setDefaultTimeout(60_000);
  const tourHome = api + '/w/' + alice.identity.workspace.id;
  await tourPage.goto(tourHome, { waitUntil: 'domcontentloaded' });
  await tourPage.getByRole('link', { name: 'Sign in with HITLy' }).waitFor();
  assert.equal(await tourPage.locator('header #hoverseer-version').innerText(), releaseVersion);
  await capture(tourPage, 'user/01-sign-in-required', '01. A bookmarked workspace requires a valid HITLy session.');
  const loginPopup = tourPage.waitForEvent('popup');
  await tourPage.getByRole('link', { name: 'Sign in with HITLy' }).click();
  const nativeLogin = await loginPopup;
  await nativeLogin.waitForURL(hitly + '/login');
  await nativeLogin.locator('input[name="email"]').waitFor();
  await capture(nativeLogin, 'user/02-native-login', '02. Native HITLy sign-in; no credential fields have been filled.');
  // Use native auth endpoint to establish the browser session without exposing
  // the generated password in any screenshot or browser trace.
  const tourLogin = await tourContext.request.post(hitly + '/api/auth/sign-in/email', {
    headers: { origin: hitly }, data: { email: 'ci-alice@example.com', password: alice.password },
  });
  assert.ok(tourLogin.ok());
  await nativeLogin.close();
  await tourPage.reload({ waitUntil: 'domcontentloaded' });
  await tourPage.locator('#workspace-home').waitFor();
  await tourPage.locator('#workspace-picker').waitFor();
  await tourPage.locator('#recent-list li').first().waitFor();
  assert.equal(await tourPage.locator('header #identity').innerText(), 'Signed in as ' + alice.identity.name);
  assert.equal(await tourPage.locator('header #hoverseer-version').innerText(), releaseVersion);
  assert.deepEqual(await tourPage.locator('#workspace-home a:visible strong').allTextContents(), ['Manage workflows', 'Review approvals', 'My runs']);
  await tourPage.locator('#studio-card').waitFor();
  assert.equal(await tourPage.locator('#workspace-admin').isVisible(), true);
  await capture(tourPage, 'user/03-personal-workspace', '03. Personal workspace home, with tools and the authorized workspace picker.');
  await tourPage.locator('#workspace-picker').selectOption(teamId);
  await tourPage.waitForURL(api + '/w/' + teamId);
  await tourPage.locator('#workspace-name').filter({ hasText: team.identity.workspace.name }).waitFor();
  await tourPage.locator('#workspace-picker').waitFor();
  assert.equal(await tourPage.locator('#studio-card').isVisible(), false);
  assert.equal(await tourPage.locator('#workspace-admin').isVisible(), false);
  await tourPage.locator('#recent-list li').first().waitFor();
  await capture(tourPage, 'user/04-team-member', '04. Shared workspace as an ordinary member; Studio is not available.');
  await tourPage.locator('#workspace-picker').selectOption(alice.identity.workspace.id);
  await tourPage.waitForURL(tourHome);
  await tourPage.locator('#workflows-card').click();
  await tourPage.getByRole('button', { name: 'Article review', exact: true }).click();
  await tourPage.locator('#fields input, #fields textarea').nth(0).fill('Scoped approval');
  await tourPage.locator('#fields input, #fields textarea').nth(1).fill('CI workspace review.');
  assert.equal(await tourPage.locator('#workspace-admin').isVisible(), false);
  assert.equal(await tourPage.locator('#edit-link').isVisible(), true);
  await tourPage.locator('#catalog li').filter({ hasText: 'shell-example' }).filter({ hasText: 'Draft — not published' }).waitFor();
  assert.equal(await tourPage.getByRole('button', { name: 'shell-example', exact: true }).count(), 0);
  assert.equal((await tourContext.request.get(api + '/v1/workspace/projects', { headers: { 'x-hitly-workspace-id': teamId } })).status(), 403);
  assert.equal((await tourContext.request.get(api + '/v1/workspace/projects', { headers: { 'x-hitly-workspace-id': bob.identity.workspace.id } })).status(), 403);
  assert.equal((await fetch(api + '/v1/workspace/projects', { headers: auth })).status, 403);
  assert.equal((await fetch(api + '/v1/workspace/projects')).status, 401);
  await capture(tourPage, 'user/05-workflow-input', '05. Choose the article review workflow and enter synthetic inputs.');
  await tourPage.locator('#start').click();
  await tourPage.locator('#run-status').filter({ hasText: 'RUNNING' }).waitFor();
  const tourRunId = await tourPage.locator('#run-id').innerText();
  const scopedApproval = { workflowId: tourRunId, statusUrl: '/v1/runs/' + tourRunId };
  await capture(tourPage, 'user/06-awaiting-approval', '06. The durable workflow is running and waiting for its human approval.');

  const item = await eventually('workspace approval', async () => {
    const r = await fetch(hitly + '/api/v1/approvals/by-run-id?plugin=temporal&runId=' + encodeURIComponent(scopedApproval.workflowId), {
      headers: { authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 404) return null;
    assert.equal(r.status, 200);
    return r.json();
  });
  const tourReview = await tourContext.newPage();
  // HITLy scrolls inside its application shell; fullPage alone clips the form.
  await tourReview.setViewportSize({ width: 1440, height: 1440 });
  await tourReview.goto(hitly + '/inbox?workspaceId=' + alice.identity.workspace.id, { waitUntil: 'networkidle' });
  const switchInbox = tourReview.getByRole('button', { name: 'Open workspace inbox' });
  if (await switchInbox.isVisible()) await switchInbox.click();
  await tourReview.getByRole('heading', { name: 'Inbox', exact: true }).waitFor();
  await capture(tourReview, 'user/07-inbox', '07. The same workspace approval is visible in the native HITLy inbox.');
  await tourReview.goto(hitly + '/inbox/' + item.id, { waitUntil: 'networkidle' });
  await tourReview.getByText('Review article draft', { exact: true }).first().waitFor();
  for (const decision of ['accept', 'reject']) {
    const control = tourReview.locator('button[name="decision"][value="' + decision + '"]');
    await control.waitFor();
    assert.ok(await control.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight;
    }), 'Approval decision control must fit in the screenshot: ' + decision);
  }
  await capture(tourReview, 'user/08-review-request', '08. Review the real approval request, its context and decision controls.');
  const decided = await context.request.post(hitly + '/api/v1/approvals/' + item.id + '/decide', {
    headers: { origin: hitly }, data: { decision: 'accept' },
  });
  assert.ok(decided.ok());
  assert.ok(!(await decided.json()).resumeError);
  await complete('workspace approval', scopedApproval, 'ready_to_publish', alice.headers);
  await tourReview.reload({ waitUntil: 'networkidle' });
  await tourReview.getByRole('heading', { name: 'Decision', exact: true }).waitFor();
  assert.ok(await tourReview.getByRole('heading', { name: 'Decision', exact: true }).evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.bottom + 100 <= window.innerHeight;
  }), 'Decision and details must fit in the screenshot');
  await capture(tourReview, 'user/09-decision-recorded', '09. HITLy records acceptance and signals the same Temporal execution.');
  await tourReview.close();
  await tourPage.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor({ timeout: 120_000 });
  await tourPage.locator('#run-result').filter({ hasText: 'ready_to_publish' }).waitFor();
  await capture(tourPage, 'user/10-completed-run', '10. The original workspace run completes with its result.');
  const tourPermalink = await tourPage.locator('#run-permalink').getAttribute('href');
  await tourPage.goto(api + tourPermalink, { waitUntil: 'domcontentloaded' });
  await tourPage.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor();
  assert.equal(await tourPage.locator('#workspace-admin').isVisible(), false);
  assert.equal(await tourPage.locator('header #identity').innerText(), 'Signed in as ' + alice.identity.name);
  await capture(tourPage, 'user/11-run-bookmark', '11. Reopen the completed run at its workspace-scoped permalink.');
  await tourPage.goto(tourHome, { waitUntil: 'domcontentloaded' });
  await eventually('Completed run appears in personal history', async () => {
    await tourPage.reload({ waitUntil: 'domcontentloaded' });
    const listed = tourPage.locator('#recent-list a[href="' + tourPermalink + '"]');
    return listed.waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  });
  await capture(tourPage, 'user/12-my-runs', '12. Return to the personal workspace and find the execution in My recent runs.');
  await tourContext.close();

  // The actual managed protocol adapters must use the same namespace router.
  const scopedMcp = new Client({ name: 'workspace-mcp', version: '1.0.0' });
  await scopedMcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', api), { requestInit: { headers: teamHeaders } }));
  try {
    const r = await scopedMcp.callTool({ name: 'start_refund_review', arguments: refund });
    assert.ok(!r.isError);
    await complete('workspace MCP', r.structuredContent, 'approved-workspace-team', teamHeaders);
  } finally {
    await scopedMcp.close();
  }
  const scopedTransport = new RestTransportFactory({
    fetchImpl(url, init) {
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(bobPrivate)) headers.set(name, value);
      return fetch(url, { ...init, headers });
    },
  });
  const scopedA2a = await new ClientFactory({ transports: [scopedTransport] }).createFromAgentCard(AgentCard.fromJSON(card));
  const scopedTask = await scopedA2a.sendMessage({
    message: { messageId: randomUUID(), role: Role.ROLE_USER,
      parts: [{ content: { $case: 'data', value: { workflow: 'refund-review', input: refund } } }] },
    configuration: { returnImmediately: true },
  });
  await complete('workspace A2A', { statusUrl: '/v1/runs/' + scopedTask.id }, 'approved-workspace-b', bobPrivate);
  const unconfiguredContext = await browser.newContext();
  t.after(() => unconfiguredContext.close());
  const unconfigured = await register(unconfiguredContext, 'CI Unconfigured', 'ci-unconfigured@example.com');
  assert.equal((await (await fetch(api + '/v1/me', { headers: unconfigured.headers })).json()).executionNamespace, null);
  assert.equal((await fetch(api + '/v1/workflows/refund-review/runs', post(refund, unconfigured.headers))).status, 403);
  await page.goto(api + '/workflows', { waitUntil: 'domcontentloaded' });
  await page.locator('#workspace-name').filter({ hasText: alice.identity.workspace.name }).waitFor();
  await page.getByRole('button', { name: 'Refund review', exact: true }).click();
  await page.locator('#fields input').nth(0).fill('scoped-browser');
  await page.locator('#fields input').nth(1).fill('5000');
  await page.locator('#start').click();
  await page.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor({ timeout: 120_000 });
  assert.match(await page.locator('#run-result').innerText(), /approved-workspace-a/);
  assert.equal(await page.locator('#run-link').isVisible(), false);
  assert.equal(await page.locator('#temporal-link').isVisible(), false);
  assert.match(await page.locator('#run-id').innerText(), /^hoverseer-/);
  assert.match(await page.locator('#deploy-note').innerText(), /administrator must validate and reload/);
  assert.equal(await page.locator('#edit-link').isVisible(), true);
  assert.equal(await page.locator('#edit-link').getAttribute('href'), 'http://localhost:3002/workflows/refund-review');
  await page.screenshot({ path: artifacts + '/screenshots/workspace-execution.png', fullPage: true });
  const runPageUrl = await page.locator('#run-permalink').getAttribute('href');
  assert.match(runPageUrl, new RegExp('^/w/' + alice.identity.workspace.id + '/runs/hoverseer-[a-f0-9]{48}$'));
  const bookmarkedRun = await context.newPage();
  await bookmarkedRun.goto(api + runPageUrl, { waitUntil: 'domcontentloaded' });
  await bookmarkedRun.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor();
  assert.match(await bookmarkedRun.locator('#run-result').innerText(), /approved-workspace-a/);
  await bookmarkedRun.reload({ waitUntil: 'domcontentloaded' });
  await bookmarkedRun.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor();
  assert.equal(await bookmarkedRun.locator('#workspace').isVisible(), false);
  await bookmarkedRun.close();
  const foreignRunPage = await bobContext.newPage();
  await foreignRunPage.goto(api + runPageUrl, { waitUntil: 'domcontentloaded' });
  await foreignRunPage.locator('#workspace-error').waitFor();
  assert.equal(await foreignRunPage.locator('#run-result').isVisible(), false);
  await foreignRunPage.goto(api + runPageUrl.replace(alice.identity.workspace.id, bob.identity.workspace.id), { waitUntil: 'domcontentloaded' });
  await foreignRunPage.locator('#run-status').filter({ hasText: 'Run not found' }).waitFor();
  assert.equal(await foreignRunPage.locator('#run-result').isVisible(), false);
  await foreignRunPage.close();
  const teamWorkflows = await teamContext.newPage();
  await teamWorkflows.goto(api + '/workflows', { waitUntil: 'domcontentloaded' });
  await teamWorkflows.locator('#workspace-name').filter({ hasText: team.identity.workspace.name }).waitFor();
  await teamWorkflows.getByRole('button', { name: 'Refund review', exact: true }).waitFor();
  await teamWorkflows.screenshot({ path: artifacts + '/screenshots/team-workflows.png', fullPage: true });
  await teamWorkflows.close();

  console.log('Checking bookmarkable workspace homes and explicit tab context');
  const aliceHome = api + '/w/' + alice.identity.workspace.id;
  const teamHome = api + '/w/' + teamId;
  await page.goto(aliceHome, { waitUntil: 'domcontentloaded' });
  await page.locator('#page-title').filter({ hasText: alice.identity.workspace.name }).waitFor();
  await page.locator('#workspace-home').waitFor();
  assert.equal(await page.locator('#studio-card').getAttribute('href'), 'http://localhost:3002');
  const pinnedTeam = await context.newPage();
  await pinnedTeam.goto(teamHome + '/workflows', { waitUntil: 'domcontentloaded' });
  await pinnedTeam.locator('#workspace-name').filter({ hasText: team.identity.workspace.name }).waitFor();
  assert.equal(await pinnedTeam.locator('#studio-link').isVisible(), false);
  assert.equal(await pinnedTeam.locator('#edit-link').isVisible(), false);
  await page.locator('#workflows-card').click();
  await page.locator('#workspace-name').filter({ hasText: alice.identity.workspace.name }).waitFor();
  await page.locator('#workspace-picker').waitFor();
  assert.ok(await page.locator('#workspace-picker option[value="' + teamId + '"]').count());
  assert.equal(await page.locator('#workspace-picker option[value="' + bob.identity.workspace.id + '"]').count(), 0);
  await page.locator('#workspace-picker').selectOption(teamId);
  await page.waitForURL(teamHome);
  await page.locator('#page-title').filter({ hasText: team.identity.workspace.name }).waitFor();
  // Hoverseer switching changes only the URL, not the HITLy selection cookie.
  assert.equal((await (await context.request.get(api + '/v1/me')).json()).workspace.id, alice.identity.workspace.id);
  const approvalHref = await page.locator('#approvals-card').getAttribute('href');
  assert.equal(approvalHref, hitly + '/inbox?workspaceId=' + teamId);
  await page.locator('#approvals-card').click();
  await page.getByRole('button', { name: 'Open workspace inbox' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Open ' + team.identity.workspace.name + ' inbox' }).count(), 1);
  assert.equal((await (await context.request.get(api + '/v1/me')).json()).workspace.id, alice.identity.workspace.id);
  await page.getByRole('button', { name: 'Open workspace inbox' }).click();
  await page.getByRole('heading', { name: 'Inbox', exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('workspaceId'), teamId);
  assert.equal(await page.locator('form[method="get"] input[name="workspaceId"]').inputValue(), teamId);
  assert.equal((await (await context.request.get(api + '/v1/me')).json()).workspace.id, teamId);
  assert.equal(await page.getByRole('link', { name: 'Back to Hoverseer · ' + team.identity.workspace.name }).getAttribute('href'), teamHome);
  const deniedInbox = await context.request.get(hitly + '/inbox?workspaceId=' + bob.identity.workspace.id);
  assert.equal(deniedInbox.status(), 404);
  assert.equal((await fetch(api + '/v1/workspaces', { headers: auth })).status, 403);
  const memberships = await json(api + '/v1/workspaces', { headers: bobPrivate });
  assert.ok(!memberships.workspaces.some(w => w.id === teamId), 'Revoked membership stays out of picker');
  // Restore native selection for the unchanged legacy smoke journey.
  await page.goto(hitly + '/inbox', { waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: 'Workspace', exact: true }).selectOption(alice.identity.workspace.id);
  await eventually('HITLy selected personal workspace again', async () =>
    (await (await context.request.get(api + '/v1/me')).json()).workspace.id === alice.identity.workspace.id);
  await pinnedTeam.reload({ waitUntil: 'domcontentloaded' });
  await pinnedTeam.locator('#workspace-name').filter({ hasText: team.identity.workspace.name }).waitFor();
  await pinnedTeam.goto(api + '/w/' + bob.identity.workspace.id, { waitUntil: 'domcontentloaded' });
  await pinnedTeam.locator('#workspace-error').waitFor();
  assert.equal(await pinnedTeam.locator('#workspace').isVisible(), false);
  assert.equal(await pinnedTeam.locator('#workspace-home').isVisible(), false);
  await pinnedTeam.close();

  console.log('Checking protected workspace Studio authoring');
  const studioA = 'http://localhost:3002';
  const studioB = 'http://localhost:3003';
  const studioTeam = 'http://localhost:3004';
  const definitionPath = '/api/workflows/refund-review';
  for (const url of [studioA, studioB, studioTeam]) {
    await eventually('protected Studio ' + url, async () => {
      const r = await fetch(url + definitionPath);
      return r.status === 401;
    });
    assert.equal((await fetch(url + '/workflows/refund-review')).status, 401);
  }
  assert.equal((await context.request.get(studioA + definitionPath)).status(), 200);
  assert.equal((await context.request.get(studioB + definitionPath)).status(), 403);
  assert.equal((await bobContext.request.get(studioA + definitionPath)).status(), 403);
  assert.equal((await bobContext.request.get(studioA + '/workflows/refund-review')).status(), 403);
  assert.equal((await bobContext.request.get(studioB + definitionPath)).status(), 200);
  assert.equal((await context.request.get(studioTeam + definitionPath)).status(), 403, 'Ordinary team member cannot author');
  assert.equal((await context.request.get(api + '/v1/studio-context/workspace-team')).status(), 403);
  assert.equal((await teamContext.request.get(studioTeam + definitionPath)).status(), 200);
  assert.equal((await bobContext.request.get(studioTeam + definitionPath)).status(), 403);
  assert.equal((await unconfiguredContext.request.get(studioA + definitionPath)).status(), 403);
  assert.equal((await fetch(api + '/v1/studio-access/workspace-a', { headers: auth })).status, 401);
  const oldStudio = await fetch(studio + definitionPath, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  assert.ok(!oldStudio || !oldStudio.ok, 'Legacy Studio must no longer expose workflow data');
  const alicePublicationUrl = studioA + '/api/hoverseer/catalog';
  assert.equal((await fetch(alicePublicationUrl)).status, 401);
  assert.equal((await bobContext.request.get(alicePublicationUrl)).status(), 403);
  assert.equal((await context.request.get(studioTeam + '/api/hoverseer/catalog')).status(), 403);
  const initialPublication = await (await context.request.get(alicePublicationUrl)).json();
  assert.ok(initialPublication.projects.includes('shell-example'));
  assert.equal((await context.request.post(alicePublicationUrl, {
    headers: { origin: studioB }, data: { action: 'publish', alias: 'untrusted', project: 'shell-example', etag: initialPublication.etag },
  })).status(), 403, 'Cross-origin catalog mutation denied');
  assert.equal((await bobContext.request.post(alicePublicationUrl, {
    headers: { origin: studioA }, data: { action: 'publish', alias: 'untrusted', project: 'shell-example', etag: initialPublication.etag },
  })).status(), 403, 'Cross-workspace author mutation denied');


  const studioHomePage = await context.newPage();
  await studioHomePage.goto(studioA + '/workflows/refund-review', { waitUntil: 'domcontentloaded' });
  await studioHomePage.getByText('Workspace: ' + alice.identity.workspace.name, { exact: true }).waitFor();
  assert.equal(await studioHomePage.getByRole('link', { name: 'Back to Hoverseer' }).getAttribute('href'), aliceHome + '/workflows');
  await studioHomePage.close();

  assert.deepEqual(await json(api + '/v1/workspace/deployment', { headers: alice.headers }), { state: 'current' });
  assert.equal((await fetch(api + '/v1/workspace/deployment', { headers: teamHeaders })).status, 403);
  const beforeAlice = await (await context.request.get(studioA + definitionPath)).json();
  const beforeBob = await (await bobContext.request.get(studioB + definitionPath)).json();
  const beforeTeam = await (await teamContext.request.get(studioTeam + definitionPath)).json();
  assert.equal((await bobContext.request.put(studioA + definitionPath, {
    headers: { origin: studioA }, data: beforeBob,
  })).status(), 403);
  assert.equal((await bobContext.request.delete(studioA + definitionPath, {
    headers: { origin: studioA },
  })).status(), 403);
  assert.equal((await context.request.put(studioA + definitionPath, {
    headers: { origin: studioB }, data: beforeAlice,
  })).status(), 403);
  assert.equal((await context.request.get(studioB + definitionPath, {
    headers: { 'x-hitly-workspace-id': alice.identity.workspace.id },
  })).status(), 403);
  assert.equal((await context.request.get(studioA + '/api/workflows/%2e%2e%2fworkspace-b')).ok(), false);

  // Real browser editor save, not a simulated Studio API or DOM.
  await page.goto(aliceHome + '/workflows', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Refund review', exact: true }).click();
  await page.locator('#edit-link').click();
  await page.waitForURL(studioA + '/workflows/refund-review');
  await page.waitForLoadState('networkidle');
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Alice protected edit');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await eventually('Studio browser saved Alice title', async () => {
    const r = await context.request.get(studioA + definitionPath);
    return r.ok() && (await r.json()).document.title === 'Alice protected edit';
  });
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(await page.getByRole('textbox', { name: 'Title', exact: true }).inputValue(), 'Alice protected edit');
  await page.getByText('Workspace: ' + alice.identity.workspace.name, { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Back to Hoverseer' }).getAttribute('href'), aliceHome + '/workflows');
  await page.screenshot({ path: artifacts + '/screenshots/protected-studio.png', fullPage: true });
  await capture(page, 'workspace-admin/02-studio-save', '02. Workspace owner edits and saves a workflow in protected Studio.');
  const studioNodes = await context.newPage();
  await studioNodes.goto(studioA + '/workflows/article-review/articleReview', { waitUntil: 'networkidle' });
  await studioNodes.getByText('requestReview', { exact: true }).first().waitFor();
  await studioNodes.screenshot({ path: artifacts + '/screenshots/studio-expanded-nodes.png', fullPage: true });
  await studioNodes.close();

  const aliceEdited = await (await context.request.get(studioA + definitionPath)).json();
  // Change behavior through the real Studio API and prove the edited YAML is executed.
  const updated = JSON.parse(JSON.stringify(aliceEdited).replaceAll('approved-workspace-a', 'approved-protected-edit'));
  assert.notDeepEqual(updated, aliceEdited);
  const saved = await context.request.put(studioA + definitionPath, {
    headers: { origin: studioA }, data: updated,
  });
  assert.equal(saved.status(), 200);
  assert.deepEqual((await (await bobContext.request.get(studioB + definitionPath)).json()).document, beforeBob.document);
  assert.deepEqual((await (await teamContext.request.get(studioTeam + definitionPath)).json()).document, beforeTeam.document);
  assert.match(await readFile('workspace-data/workspace-a/refund-review/workflow.yaml', 'utf8'), /approved-protected-edit/);
  assert.doesNotMatch(await readFile('workspace-data/workspace-b/refund-review/workflow.yaml', 'utf8'), /approved-protected-edit/);

  assert.deepEqual(await json(api + '/v1/workspace/deployment', { headers: alice.headers }), { state: 'changed' });
  const deploymentPage = await context.newPage();
  await deploymentPage.goto(aliceHome, { waitUntil: 'domcontentloaded' });
  await deploymentPage.locator('#deployment-state').filter({ hasText: 'Saved workflow changes are not loaded' }).waitFor();
  await capture(deploymentPage, 'workspace-admin/03-awaiting-deployment', '03. The workspace home warns that saved definitions are not loaded.');
  console.log('Checking independent saved workflow schema and safe activation');
  const independent = structuredClone(updated);
  independent.input.schema.document.properties.extra = { type: 'string' };
  const independentSave = await context.request.put(studioA + definitionPath, {
    headers: { origin: studioA }, data: independent,
  });
  assert.equal(independentSave.status(), 200);
  const priorCatalog = await json(api + '/v1/workspace/workflows', { headers: alice.headers });
  assert.equal(priorCatalog.find(item => item.name === 'refund-review').inputSchema.properties.extra, undefined);
  // Real author publication updates only the desired catalog. The API and
  // worker still see their old, immutable deployed snapshot.
  // Start with the seeded workspace, no user-authored workflows. Create and
  // edit via the actual protected Studio UI, then round-trip the exported YAML.
  const authorPage = await context.newPage();
  authorPage.setViewportSize({ width: 1440, height: 900 });
  const inventoryUrl = aliceHome + '/workflows';
  await authorPage.goto(inventoryUrl, { waitUntil: 'domcontentloaded' });
  await authorPage.locator('#catalog li').filter({ hasText: 'shell-example' }).waitFor();
  assert.ok(!(await json(api + '/v1/workspace/projects', { headers: alice.headers })).some(p => p.project === 'ci-author-flow'));
  await capture(authorPage, 'workspace-admin/04-initial-inventory', '04. The seeded workspace offers New workflow, Import YAML and a unified workflow inventory.');
  const authoringUrl = api + '/v1/workspace/authoring';
  const ownerHeaders = { 'x-hitly-workspace-id': alice.identity.workspace.id };
  assert.equal((await fetch(authoringUrl)).status, 401);
  assert.equal((await fetch(authoringUrl, { headers: alice.headers })).status, 403);
  assert.equal((await bobContext.request.get(authoringUrl, { headers: ownerHeaders })).status(), 403);
  assert.equal((await context.request.get(authoringUrl, { headers: { 'x-hitly-workspace-id': teamId } })).status(), 403);
  assert.equal((await context.request.post(authoringUrl, { headers: { ...ownerHeaders, origin: studioB }, data: { action: 'create', project: 'forbidden', yaml: '' } })).status(), 403);
  assert.equal((await context.request.get(authoringUrl, { headers: ownerHeaders })).status(), 200);
  await authorPage.getByRole('button', { name: 'New workflow', exact: true }).click();
  await authorPage.getByLabel('Project name').fill('cancelled-workflow');
  await authorPage.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await authorPage.locator('#author-dialog').isVisible(), false);
  assert.equal(authorPage.url(), inventoryUrl);
  assert.ok(!(await json(api + '/v1/workspace/projects', { headers: alice.headers })).some(p => p.project === 'cancelled-workflow'));
  await authorPage.getByRole('button', { name: 'New workflow', exact: true }).click();
  await authorPage.getByLabel('Project name').fill('shell-example');
  await authorPage.getByRole('button', { name: 'Create & edit', exact: true }).click();
  await authorPage.locator('#author-message').filter({ hasText: 'Project already exists' }).waitFor();
  await capture(authorPage, 'workspace-admin/19-create-conflict', '19. A duplicate name is rejected in the dashboard dialog without losing the input.');
  await authorPage.getByLabel('Project name').fill('ci-author-flow');
  assert.equal(await authorPage.locator('#author-message').textContent(), '');
  assert.equal(authorPage.url(), inventoryUrl);
  assert.equal(await authorPage.locator('#author-dialog').isVisible(), true);
  await capture(authorPage, 'workspace-admin/05-new-workflow', '05. Create a new draft without manually writing catalog files.');
  await authorPage.getByRole('button', { name: 'Create & edit', exact: true }).click();
  await authorPage.waitForURL(studioA + '/workflows/ci-author-flow');
  const authorDefinitionUrl = studioA + '/api/workflows/ci-author-flow';
  try {
    const title = authorPage.getByRole('textbox', { name: 'Title', exact: true });
    await title.waitFor();
    await authorPage.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.trim() === 'All changes saved');
    await title.fill('CI authored workflow');
    await authorPage.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.trim() === 'Unsaved changes');
    // Wait for the actual browser PUT, not a racing GET while Studio writes.
    const [saved] = await Promise.all([
      authorPage.waitForResponse(response => response.url() === authorDefinitionUrl && response.request().method() === 'PUT'),
      authorPage.getByRole('button', { name: 'Save', exact: true }).click(),
    ]);
    assert.equal(saved.status(), 200, 'Studio browser save HTTP status');
    assert.equal((await saved.json()).document.title, 'CI authored workflow', 'Studio browser save response title');
    await authorPage.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.trim() === 'All changes saved');
    const persisted = await context.request.get(authorDefinitionUrl);
    assert.equal(persisted.status(), 200, 'Read saved workflow');
    assert.equal((await persisted.json()).document.title, 'CI authored workflow', 'Saved workflow title on disk');
  } catch (error) {
    await authorPage.screenshot({ path: artifacts + '/screenshots/author-save-failed.png', fullPage: true }).catch(() => {});
    throw error;
  }
  await capture(authorPage, 'workspace-admin/06-edit-new-draft', '06. Edit and save the newly created workflow in Studio.');
  await authorPage.getByRole('link', { name: 'Back to Hoverseer' }).click();
  await authorPage.waitForURL(inventoryUrl);
  const draftRow = authorPage.locator('#catalog li').filter({ hasText: 'ci-author-flow' });
  await draftRow.filter({ hasText: 'Draft — not published' }).waitFor();
  await draftRow.getByRole('link', { name: 'Edit', exact: true }).click();
  await authorPage.waitForURL(studioA + '/workflows/ci-author-flow');
  await eventually('Reopen saved editor', async () => (await authorPage.getByRole('textbox', { name: 'Title', exact: true }).inputValue()) === 'CI authored workflow');
  await capture(authorPage, 'workspace-admin/20-reopen-draft', '20. Reopening Edit from the inventory shows the previously saved workflow.');
  await authorPage.getByRole('link', { name: 'Back to Hoverseer' }).click();
  await authorPage.waitForURL(inventoryUrl);
  await draftRow.waitFor();
  const downloadPromise = authorPage.waitForEvent('download');
  await draftRow.getByRole('link', { name: 'Export YAML', exact: true }).click();
  const exported = await downloadPromise;
  assert.equal(exported.suggestedFilename(), 'ci-author-flow.yaml');
  const source = await readFile(await exported.path(), 'utf8');
  assert.match(source, /CI authored workflow/);
  await capture(authorPage, 'workspace-admin/07-export-draft', '07. The saved draft remains unpublished and can be exported as YAML.');
  await authorPage.getByRole('button', { name: 'Import YAML', exact: true }).click();
  await authorPage.getByLabel('Project name').fill('ci-imported-flow');
  await authorPage.getByLabel('Workflow YAML', { exact: true }).fill('invalid: [');
  await authorPage.getByRole('button', { name: 'Import & edit', exact: true }).click();
  await authorPage.locator('#author-message').filter({ hasText: 'Invalid workflow YAML' }).waitFor();
  await capture(authorPage, 'workspace-admin/21-import-error', '21. Invalid YAML stays in the dialog for correction.');
  await authorPage.getByLabel('Workflow YAML', { exact: true }).fill(source);
  assert.equal(await authorPage.locator('#author-message').textContent(), '');
  await authorPage.locator('#author-yaml-file').setInputFiles({ name: 'workflow.yaml', mimeType: 'application/yaml', buffer: Buffer.from(source) });
  await eventually('YAML file input populated', async () => (await authorPage.getByLabel('Workflow YAML', { exact: true }).inputValue()) === source);
  assert.equal(authorPage.url(), inventoryUrl);
  await capture(authorPage, 'workspace-admin/08-import-yaml', '08. Import the exported YAML as an independent draft.');
  await authorPage.getByRole('button', { name: 'Import & edit', exact: true }).click();
  await authorPage.waitForURL(studioA + '/workflows/ci-imported-flow');
  const imported = await context.request.get(studioA + '/api/workflows/ci-imported-flow');
  assert.ok(imported.ok());
  assert.equal((await imported.json()).document.title, 'CI authored workflow');
  assert.equal((await bobContext.request.get(studioA + '/api/hoverseer/catalog?export=ci-author-flow')).status(), 403);
  assert.equal((await context.request.post(studioTeam + '/api/hoverseer/catalog', {
    headers: { origin: studioTeam }, data: { action: 'create', project: 'member-forbidden', yaml: '' },
  })).status(), 403);
  const memberInventory = await context.newPage();
  await memberInventory.goto(teamHome + '/workflows', { waitUntil: 'domcontentloaded' });
  await memberInventory.locator('#catalog .workflow-choice').first().waitFor();
  assert.equal(await memberInventory.locator('#author-actions').isVisible(), false);
  assert.equal(await memberInventory.locator('#catalog .inventory-actions').count(), 0);
  await capture(memberInventory, 'workspace-admin/09-member-inventory', '09. An ordinary member can run published workflows but cannot author.');
  await memberInventory.close();
  assert.ok(!(await json(api + '/v1/workspace/projects', { headers: bobPrivate })).some(p => p.project.startsWith('ci-author') || p.project.startsWith('ci-imported')));
  await authorPage.goto(inventoryUrl, { waitUntil: 'domcontentloaded' });
  await draftRow.getByRole('button', { name: 'Publish', exact: true }).click();
  await authorPage.getByLabel('Saved project').waitFor();
  await eventually('Author draft selected for publication', async () => (await authorPage.getByLabel('Saved project').inputValue()) === 'ci-author-flow');
  await eventually('Publication alias initialized', async () => await authorPage.getByLabel('Workflow name').isEnabled() && (await authorPage.getByLabel('Workflow name').inputValue()) === 'ci-author-flow');
  await authorPage.getByLabel('Workflow name').fill('ci-author-flow');
  await capture(authorPage, 'workspace-admin/22-publication-dialog', '22. Publication confirmation stays in the workspace dashboard and explains operator activation.');
  await authorPage.getByRole('button', { name: 'Stage publication' }).click();
  await authorPage.getByRole('status').filter({ hasText: 'Saved catalog updated' }).waitFor();
  await authorPage.goto(inventoryUrl, { waitUntil: 'domcontentloaded' });
  await draftRow.filter({ hasText: 'Pending activation' }).waitFor();
  assert.equal(await draftRow.locator('.workflow-choice').count(), 0);
  await capture(authorPage, 'workspace-admin/10-pending-activation', '10. Publication is staged and cannot run until an operator activates the workspace.');
  const ownerCatalog = await (await context.request.get(alicePublicationUrl)).json();
  const publicationPage = await context.newPage();
  await publicationPage.setViewportSize({ width: 1440, height: 900 });
  await publicationPage.goto(aliceHome + '/workflows', { waitUntil: 'domcontentloaded' });
  await publicationPage.locator('#catalog li').filter({ hasText: 'shell-example' }).getByRole('button', { name: 'Publish', exact: true }).click();
  await publicationPage.getByLabel('Saved project').waitFor();
  await eventually('Publication opens with selected draft', async () => (await publicationPage.getByLabel('Saved project').inputValue()) === 'shell-example');
  await eventually('Shell publication alias initialized', async () => await publicationPage.getByLabel('Workflow name').isEnabled() && (await publicationPage.getByLabel('Workflow name').inputValue()) === 'shell-example');
  await publicationPage.getByLabel('Workflow name').fill('alice-shell');
  await publicationPage.getByRole('button', { name: 'Stage publication' }).click();
  await publicationPage.getByRole('status').filter({ hasText: 'Saved catalog updated' }).waitFor();
  await publicationPage.locator('#catalog li').filter({ hasText: 'shell-example' }).filter({ hasText: 'Pending activation' }).waitFor();
  assert.equal((await (await context.request.get(alicePublicationUrl)).json()).mapping['alice-shell'], 'shell-example', 'The exact alias entered in the dashboard must be saved');
  await capture(publicationPage, 'workspace-admin/11-shell-publication-staged', '11. Alice stages a private published alias in the dashboard dialog, pending operator activation.');
  await publicationPage.close();
  assert.equal((await context.request.post(alicePublicationUrl, {
    headers: { origin: studioA },
    data: { action: 'publish', alias: 'stale-author', project: 'shell-example', etag: ownerCatalog.etag },
  })).status(), 409, 'Concurrent stale author edit refused');
  assert.ok(!(await json(api + '/v1/workspace/workflows', { headers: alice.headers })).some(i => i.name === 'alice-shell'));
  assert.ok(!(await json(api + '/v1/workspace/workflows', { headers: bobPrivate })).some(i => i.name === 'alice-shell'));
  assert.equal((await fetch(api + '/v1/workspace/workflows/alice-shell/runs', post({ message: 'denied' }, bobPrivate))).status, 404);
  const stagedProjects = await json(api + '/v1/workspace/projects', { headers: alice.headers });
  assert.equal(stagedProjects.find(p => p.project === 'shell-example').state, 'pending');

  // Bob independently stages an alias and a schema change; reloading the
  // shared API for Alice must never deploy Bob's saved changes.
  const bobPublication = await (await bobContext.request.get(studioB + '/api/hoverseer/catalog')).json();
  assert.equal((await bobContext.request.post(studioB + '/api/hoverseer/catalog', {
    headers: { origin: studioB },
    data: { action: 'publish', alias: 'bob-staged', project: 'shell-example', etag: bobPublication.etag },
  })).status(), 200);
  const bobEdited = structuredClone(beforeBob);
  bobEdited.input.schema.document.properties.bobPending = { type: 'string' };
  assert.equal((await bobContext.request.put(studioB + definitionPath, {
    headers: { origin: studioB }, data: bobEdited,
  })).status(), 200);
  await compose(...overlay, 'restart', 'api');
  await eventually('API restart preserves pending workspace aliases and schemas', async () => {
    const response = await fetch(api + '/v1/workspace/workflows', { headers: alice.headers });
    return response.ok && !(await response.json()).some(i => i.name === 'alice-shell');
  });
  const bobAfterRestart = await json(api + '/v1/workspace/workflows', { headers: bobPrivate });
  assert.ok(!bobAfterRestart.some(i => i.name === 'bob-staged'));
  assert.equal(bobAfterRestart.find(i => i.name === 'refund-review').inputSchema.properties.bobPending, undefined);
  await complete('Bob unaffected by pending deployment', await mappedStart(bobPrivate), 'approved-workspace-b', bobPrivate);
  await exec('./hoverseer', ['docker', 'reload', 'workspace-a'], { timeout: 180_000 });
  await eventually('workspace catalog reloaded from edited YAML', async () => {
    const r = await fetch(api + '/v1/workspace/workflows', { headers: alice.headers });
    return r.ok && (await r.json()).some(item => item.title === 'Alice protected edit');
  });
  const independentRefund = (await json(api + '/v1/workspace/workflows', { headers: alice.headers })).find(item => item.name === 'refund-review');
  assert.equal(independentRefund.inputSchema.properties.extra.type, 'string');
  assert.equal((await fetch(api + '/v1/workflows/refund-review/runs', post(refund, alice.headers))).status, 409);
  await complete('protected Studio edited execution', await json(api + independentRefund.startUrl, post({ ...refund, extra: 'private schema' }, alice.headers), 202), 'approved-protected-edit', alice.headers);
  await authorPage.goto(inventoryUrl, { waitUntil: 'domcontentloaded' });
  await draftRow.filter({ hasText: 'Published — ready to run' }).waitFor();
  await draftRow.getByRole('button', { name: 'CI authored workflow', exact: true }).click();
  await authorPage.locator('#fields input').fill('ci-authored-result');
  await capture(authorPage, 'workspace-admin/12-ready-run-input', '12. Operator activation enables the new workflow; supply its input.');
  await authorPage.locator('#start').click();
  await authorPage.locator('#run-status').filter({ hasText: 'COMPLETED' }).waitFor({ timeout: 120_000 });
  await authorPage.locator('#run-result').filter({ hasText: 'ci-authored-result' }).waitFor();
  await capture(authorPage, 'workspace-admin/13-completed-authored-run', '13. The new workflow completes and returns the supplied input.');
  assert.ok(!(await json(api + '/v1/workspace/workflows', { headers: bobPrivate })).some(p => p.name === 'ci-author-flow'));
  const deployedAlice = await json(api + '/v1/workspace/workflows', { headers: alice.headers });
  const publishedShell = deployedAlice.find(i => i.name === 'alice-shell');
  assert.ok(publishedShell, 'Operator activation must load the exact staged alias: alice-shell');
  assert.equal(publishedShell.startUrl, '/v1/workspace/workflows/alice-shell/runs');
  assert.equal((await fetch(api + publishedShell.startUrl, post({ message: 'denied' }, bobPrivate))).status, 404);
  assert.ok(!(await json(api + '/v1/workspace/workflows', { headers: bobPrivate })).some(i => i.name === 'alice-shell' || i.name === 'bob-staged'));
  assert.ok(!(await json(api + '/v1/workflows')).some(i => i.name === 'alice-shell'));
  const publishedRun = await json(api + publishedShell.startUrl, post({ message: 'published-alice' }, alice.headers), 202);
  const publishedResult = await complete('Alice published private shell', publishedRun, undefined, alice.headers);
  assert.match(JSON.stringify(publishedResult.result), /published-alice/);
  assert.equal((await json(api + '/v1/workspace/projects', { headers: alice.headers })).find(i => i.project === 'shell-example').state, 'loaded');
  assert.deepEqual(await json(api + '/v1/workspace/deployment', { headers: alice.headers }), { state: 'current' });
  await deploymentPage.reload({ waitUntil: 'domcontentloaded' });
  await deploymentPage.locator('#deployment-state').filter({ hasText: 'Saved managed definitions match' }).waitFor();
  await capture(deploymentPage, 'workspace-admin/14-reloaded', '14. After the operator reload, the saved definitions match the loaded API catalog.');
  await deploymentPage.close();
  await draftRow.getByRole('button', { name: 'Publish / Unpublish', exact: true }).click();
  await authorPage.getByRole('button', { name: 'Stage unpublish ci-author-flow', exact: true }).waitFor();
  await capture(authorPage, 'workspace-admin/23-unpublish-dialog', '23. Stage removal from the same styled dialog, keeping the draft.');
  await authorPage.getByRole('button', { name: 'Stage unpublish ci-author-flow', exact: true }).click();
  await authorPage.getByRole('status').filter({ hasText: 'Saved catalog updated' }).waitFor();
  await authorPage.goto(inventoryUrl, { waitUntil: 'domcontentloaded' });
  await draftRow.filter({ hasText: 'Pending removal' }).waitFor();
  await capture(authorPage, 'workspace-admin/15-pending-removal', '15. Unpublish is staged; the running version remains until operator activation.');

  const activeBeforeUnpublish = await readFile('workspace-deployed/workspace-a/current/catalog.yaml', 'utf8');
  assert.match(activeBeforeUnpublish, /alice-shell/);
  const publicationAfterDeploy = await (await context.request.get(alicePublicationUrl)).json();
  assert.equal((await context.request.post(alicePublicationUrl, {
    headers: { origin: studioA },
    data: { action: 'unpublish', alias: 'alice-shell', etag: publicationAfterDeploy.etag },
  })).status(), 200);
  assert.equal((await json(api + '/v1/workspace/projects', { headers: alice.headers })).find(i => i.project === 'shell-example').state, 'pending-removal');
  assert.ok((await json(api + '/v1/workspace/workflows', { headers: alice.headers })).some(i => i.name === 'alice-shell'));
  assert.match(await readFile('workspace-deployed/workspace-a/current/catalog.yaml', 'utf8'), /alice-shell/);
  await exec('./hoverseer', ['docker', 'reload', 'workspace-a'], { timeout: 180_000 });
  await eventually('operator unpublishes Alice alias', async () => {
    const response = await fetch(api + '/v1/workspace/workflows', { headers: alice.headers });
    return response.ok && !(await response.json()).some(i => i.name === 'alice-shell');
  });
  assert.equal((await fetch(api + '/v1/workspace/workflows/alice-shell/runs', post({ message: 'not published' }, alice.headers))).status, 404);
  assert.ok(!(await json(api + '/v1/workspace/workflows', { headers: bobPrivate })).some(i => i.name === 'bob-staged'));
  assert.equal((await json(api + '/v1/workspace/projects', { headers: alice.headers })).find(i => i.project === 'shell-example').state, 'unpublished');

  await authorPage.goto(inventoryUrl, { waitUntil: 'domcontentloaded' });
  await draftRow.filter({ hasText: 'Draft — not published' }).waitFor();
  assert.equal(await draftRow.locator('.workflow-choice').count(), 0);
  assert.equal((await fetch(api + '/v1/workspace/workflows/ci-author-flow/runs', post({ message: 'not published' }, alice.headers))).status, 404);
  await capture(authorPage, 'workspace-admin/16-unpublished', '16. Operator activation removes the runnable version while keeping the saved draft.');
  await authorPage.setViewportSize({ width: 390, height: 844 });
  await authorPage.getByRole('button', { name: 'New workflow', exact: true }).click();
  await authorPage.getByLabel('Project name').fill('mobile-example');
  assert.equal(await authorPage.locator('#author-dialog').evaluate(dialog => dialog.getBoundingClientRect().right <= innerWidth), true);
  await capture(authorPage, 'workspace-admin/24-narrow-create', '24. Creation dialog adapts to a narrow viewport.');
  await authorPage.keyboard.press('Escape');
  assert.equal(await authorPage.locator('#author-dialog').isVisible(), false);
  await authorPage.close();
  await complete('Bob unaffected by Alice edit', await mappedStart(bobPrivate), 'approved-workspace-b', bobPrivate);
  await complete('Team unaffected by Alice edit', await mappedStart(teamHeaders), 'approved-workspace-team', teamHeaders);
  const bobSessionPage = await bobContext.newPage();
  const bobHome = api + '/w/' + bob.identity.workspace.id;
  await bobSessionPage.goto(bobHome, { waitUntil: 'domcontentloaded' });
  await bobSessionPage.locator('#workspace-name').filter({ hasText: bob.identity.workspace.name }).waitFor();
  await bobSessionPage.locator('#recent-runs').waitFor();
  assert.equal(await bobSessionPage.locator('#identity').innerText(), 'Signed in as ' + bob.identity.name);
  await capture(bobSessionPage, 'workspace-admin/17-dashboard-bob', '17. Bob sees his own signed-in identity and native HITLy account link.');
  const accountPopup = bobSessionPage.waitForEvent('popup');
  await bobSessionPage.locator('#account-link').click();
  const nativeAccount = await accountPopup;
  await nativeAccount.waitForURL(hitly + '/settings/profile');
  const nativeMenu = nativeAccount.getByRole('button', { name: bob.identity.name, exact: true });
  await eventually('Native HITLy user menu', async () => {
    if (await nativeAccount.getByRole('button', { name: 'Sign out', exact: true }).isVisible()) return true;
    await nativeMenu.click();
    return false;
  });
  await nativeAccount.getByRole('button', { name: 'Sign out', exact: true }).click();
  await nativeAccount.waitForURL(hitly + '/login');
  await nativeAccount.close();
  assert.equal((await bobContext.request.get(studioB + definitionPath)).status(), 401);
  await bobSessionPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await bobSessionPage.getByRole('link', { name: 'Sign in with HITLy' }).waitFor();
  assert.equal(await bobSessionPage.locator('#workspace-home').isVisible(), false);
  assert.equal(await bobSessionPage.locator('#recent-runs').isVisible(), false);
  assert.equal(await bobSessionPage.locator('header #identity').innerText(), 'Sign in required');
  assert.equal(await bobSessionPage.locator('#account-link').isVisible(), false);
  assert.equal(bobSessionPage.url(), bobHome);
  await capture(bobSessionPage, 'workspace-admin/18-dashboard-signed-out', '18. Native HITLy sign-out removes identity and workspace content.');

  console.log('Checking live Infisical credentials for personal and team workspaces');
  // Give Bob and the team their own real HITLy projects, rather than sharing
  // Alice's approval key. All setup uses HITLy's existing browser and API.
  const bobAgain = await bobContext.request.post(hitly + '/api/auth/sign-in/email', {
    headers: { origin: hitly }, data: { email: 'ci-bob@example.com', password: bob.password },
  });
  assert.ok(bobAgain.ok(), 'Bob signs in for credential tests');
  await bobSessionPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await bobSessionPage.locator('#workspace-name').filter({ hasText: bob.identity.workspace.name }).waitFor();
  assert.equal(bobSessionPage.url(), bobHome);
  await bobSessionPage.close();
  const bobAgainToken = bobAgain.headers()['set-auth-token'] ?? (await bobAgain.json()).token;
  assert.ok(bobAgainToken);
  const bobVaultHeaders = { authorization: 'Bearer ' + bobAgainToken, 'x-hitly-workspace-id': bob.identity.workspace.id };
  async function createVaultApproval(ctx, namespace) {
    const editor = await ctx.newPage();
    editor.setDefaultTimeout(60_000);
    await editor.goto(hitly + '/projects', { waitUntil: 'networkidle' });
    const button = editor.getByRole('button', { name: 'New project', exact: true });
    const dialog = editor.getByRole('dialog');
    await eventually('HITLy credential project dialog', async () => {
      if (await dialog.isVisible()) return true;
      await button.click({ timeout: 5000 });
      return dialog.isVisible();
    }, 30_000);
    await editor.locator('dialog input[name="name"]').fill('Vault ' + namespace);
    await editor.locator('dialog select[name="plugin"]').selectOption('temporal');
    await editor.getByRole('button', { name: 'Create', exact: true }).click();
    await editor.waitForURL(/\/projects\/[^/]+\/config/);
    await editor.waitForLoadState('networkidle');
    const projectId = new URL(editor.url()).pathname.split('/')[2];
    const cfg = await ctx.request.patch(hitly + '/api/v1/projects/' + projectId + '/config', {
      headers: { origin: hitly },
      data: { name: 'Vault ' + namespace, address: 'temporal:7233', baseUrl: 'temporal:7233',
        namespace, taskQueue: 'articleReview', sla: '10' },
    });
    assert.ok(cfg.ok(), 'Vault HITLy project configuration');
    await editor.getByRole('button', { name: 'Create key', exact: true }).click();
    const notice = editor.getByText('Copy now — this is shown once:', { exact: false });
    await notice.waitFor();
    const apiKey = (await notice.innerText()).match(/hitly_[A-Za-z0-9_-]+/)?.[0];
    assert.ok(apiKey, 'Vault HITLy project API key');
    await editor.close();
    return { projectId, apiKey };
  }
  const credentials = {
    a: { projectId, apiKey },
    b: await createVaultApproval(bobContext, 'workspace-b'),
    team: await createVaultApproval(teamContext, 'workspace-team'),
  };
  await configureInfisicalServer();
  const vaultOverlay = [...overlay, '-f', 'compose.infisical.yaml'];
  await compose(...vaultOverlay, 'up', '-d', 'infisical', 'dashboard');
  const credentialsHome = await context.newPage();
  await waitForHomepage(credentialsHome, true);
  assert.equal(await credentialsHome.locator('a[href*=":8233"]').count(), 0);
  assert.equal(await credentialsHome.locator('a[href*=":3000"]').count(), 0);
  await capture(credentialsHome, 'operator/03-credentials-enabled', '03. The shared launchpad includes the optional Credentials link only when configured.');
  await credentialsHome.close();
  await eventually('Infisical', async () => (await fetch('http://localhost:8084/api/status', {
    signal: AbortSignal.timeout(5000),
  })).ok, 240_000);
  const vaultAdmin = await provisionInfisical(credentials);
  // Remove direct approval keys. Success now requires live SDK authentication
  // and a secret read in the actual worker container.
  const clear = Object.fromEntries(['A', 'B', 'TEAM'].flatMap(suffix => [
    ['WORKSPACE_' + suffix + '_HITLY_PROJECT_ID', ''],
    ['WORKSPACE_' + suffix + '_HITLY_API_KEY', ''],
  ]));
  Object.assign(process.env, clear);
  const directEnv = (await readFile('.env', 'utf8')).split('\n')
    .filter(line => !Object.keys(clear).some(key => line.startsWith(key + '='))).join('\n');
  await writeFile('.env', directEnv + '\n', { mode: 0o600 });
  await compose(...vaultOverlay, 'up', '-d', '--no-deps', '--force-recreate', 'cruncher-a', 'cruncher-b', 'cruncher-team');

  for (const [suffix, namespace, headers, reviewer] of [
    ['a', 'workspace-a', alice.headers, context],
    ['b', 'workspace-b', bobVaultHeaders, bobContext],
    ['team', 'workspace-team', teamHeaders, teamContext],
  ]) {
    const secret = credentials[suffix];
    const run = await mappedStart(headers, 'article-review', { headline: 'Infisical ' + suffix, draft: 'Vault smoke approval.' });
    const approval = await eventually('Infisical approval ' + suffix, async () => {
      const r = await fetch(hitly + '/api/v1/approvals/by-run-id?plugin=temporal&runId=' + encodeURIComponent(run.workflowId), {
        headers: { authorization: 'Bearer ' + secret.apiKey }, signal: AbortSignal.timeout(15_000),
      });
      if (r.status === 404) return null;
      assert.equal(r.status, 200);
      return r.json();
    });
    const decision = await reviewer.request.post(hitly + '/api/v1/approvals/' + approval.id + '/decide', {
      headers: { origin: hitly }, data: { decision: 'accept' },
    });
    assert.ok(decision.ok(), 'Vault approval decision');
    assert.ok(!(await decision.json()).resumeError);
    await complete('Infisical approval ' + suffix, run, 'ready_to_publish', headers);
    const history = await exec('docker', ['compose', 'exec', '-T', 'temporal', 'temporal', 'workflow', 'show',
      '--namespace', namespace, '--workflow-id', run.workflowId, '--output', 'json'],
    { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
    for (const value of Object.values(credentials).flatMap(item => [item.projectId, item.apiKey])) {
      assert.ok(!history.stdout.includes(value) && !history.stdout.includes(Buffer.from(value).toString('base64')),
        'Approval credential must not appear in Temporal history');
    }
  }

  console.log('Capturing the native Infisical project access controls (no secret values)');
  const vaultBrowser = await browser.newContext();
  t.after(() => vaultBrowser.close());
  const vaultPage = await vaultBrowser.newPage();
  vaultPage.setDefaultTimeout(60_000);
  await vaultPage.goto('http://localhost:8084/login', { waitUntil: 'domcontentloaded' });
  await vaultPage.locator('input[name="email"]').fill(vaultAdmin.email);
  await vaultPage.locator('input[name="password"]').fill(vaultAdmin.password);
  await vaultPage.getByRole('button', { name: 'Continue with Email' }).click();
  await vaultPage.waitForURL(/\/organizations\/[^/]+\/projects/, { timeout: 90_000 });
  // API bootstrap creates the administrator, but the pinned native UI still
  // requires the first-run access/review wizard. Complete it with the secure
  // invite-only default, not a bypass or direct database update.
  const projectsUrl = 'http://localhost:8084/organizations/' + vaultAdmin.organizationId + '/projects/secret-management';
  await vaultPage.goto(projectsUrl, { waitUntil: 'domcontentloaded' });
  try {
    await vaultPage.getByText('Control who can join', { exact: true }).waitFor();
    assert.equal(await vaultPage.locator('#signup-disabled').getAttribute('data-state'), 'checked', 'Invite-only default');
    await vaultPage.getByRole('button', { name: 'Continue', exact: true }).click();
    await vaultPage.getByText('Review your settings', { exact: true }).waitFor();
    await vaultPage.getByRole('button', { name: 'Finish setup', exact: true }).click();
    await vaultPage.getByText('Your instance is ready.', { exact: true }).waitFor();
    await vaultPage.getByRole('button', { name: /Go to dashboard/ }).click();
    await vaultPage.waitForURL(/\/organizations\/[^/]+\/projects/);
    await vaultPage.goto(projectsUrl, { waitUntil: 'domcontentloaded' });
    await vaultPage.getByText('Hoverseer a', { exact: true }).first().waitFor();
    await vaultPage.getByText('Hoverseer b', { exact: true }).first().waitFor();
    await vaultPage.getByText('Hoverseer team', { exact: true }).first().waitFor();
  } catch (error) {
    await vaultPage.screenshot({ path: artifacts + '/screenshots/infisical-project-list-failure.png', fullPage: true });
    throw error;
  }
  await vaultPage.screenshot({ path: artifacts + '/screenshots/infisical-projects.png', fullPage: true });
  await vaultPage.goto('http://localhost:8084/organizations/' + vaultAdmin.organizationId
    + '/projects/secret-management/' + vaultAdmin.projectIds.a + '/access-management', { waitUntil: 'domcontentloaded' });
  try {
    await vaultPage.getByRole('tab', { name: 'Machine Identities' }).click();
    await vaultPage.getByText('Cruncher a', { exact: true }).first().waitFor();
  } catch (error) {
    await vaultPage.screenshot({ path: artifacts + '/screenshots/infisical-access-failure.png', fullPage: true });
    throw error;
  }
  await vaultPage.screenshot({ path: artifacts + '/screenshots/infisical-workspace-access.png', fullPage: true });
  await capture(vaultPage, 'operator/02-optional-vault-access', '02. Optional Infisical machine identity access for a workspace; no secret values displayed.');
  await vaultPage.close();
});
