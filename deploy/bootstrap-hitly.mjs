// Run inside the existing HITLy container; credentials arrive only on stdin.
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const base = 'http://localhost:3001';
const [createAccount, createProject, ageConfirmed] = process.argv.slice(1);
const name = 'Hoverseer approvals';
const description = 'Managed by Hoverseer initial Docker provisioning';

async function main() {
  const { HITLY_ADMIN_EMAIL: email, HITLY_ADMIN_PASSWORD: password } = parseEnv(readFileSync(0, 'utf8'));
  if (!email || !password) throw new Error('Missing initial account credentials');

  const deadline = Date.now() + 240_000;
  let ready = false;
  while (Date.now() < deadline) {
    const response = await fetch(base + '/api/v1/health', { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (response?.ok) {
      ready = true;
      break;
    }
    await sleep(1000);
  }
  if (!ready) throw new Error('HITLy not ready');

  const auth = (path, data) => fetch(base + '/api/auth/' + path + '/email', {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(60_000),
  });
  const sessionToken = async response => response.ok &&
    (response.headers.get('set-auth-token') || (await response.json()).token);

  let token;
  if (createAccount === '1') {
    if (ageConfirmed !== '1') throw new Error('Initial account age confirmation required');
    const signup = await auth('sign-up', { name: 'Hoverseer Admin', email, password, ageConfirmed: true });
    token = await sessionToken(signup);
    // Recover an interrupted setup only with successful native authentication.
    if (!token && ![400, 409, 422].includes(signup.status) && !signup.ok) {
      throw new Error('Initial account not provisioned');
    }
  }
  if (!token) token = await sessionToken(await auth('sign-in', { email, password }));
  if (typeof token !== 'string' || !token) throw new Error('Initial account not authenticated');
  if (createProject !== '1') return;

  const headers = { origin: base, authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(base + '/api/v1/' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error('HITLy provisioning HTTP ' + response.status);
    return response.json();
  };
  const workspace = await request('workspace');
  if (workspace.role !== 'owner' || !workspace.id) throw new Error('Initial account must own the workspace');
  headers['x-hitly-workspace-id'] = workspace.id;

  const { projects } = await request('projects');
  const matches = projects.filter(project => project.name === name);
  if (matches.length > 1 || (matches.length === 1 &&
      (matches[0].description !== description || matches[0].plugin !== 'temporal' ||
       matches[0].status !== 'live' || !matches[0].canAdmin))) {
    throw new Error('Conflicting project; refusing to modify it');
  }
  const projectId = matches[0]?.id ?? (await request('projects', 'POST', { name, description, plugin: 'temporal' })).id;
  if (typeof projectId !== 'string' || !/^prj_[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('Invalid project ID');
  const projectPath = 'projects/' + projectId;
  await request(projectPath + '/config', 'PATCH', {
    name, description, address: 'temporal:7233', baseUrl: 'temporal:7233', namespace: 'default',
    taskQueue: 'articleReview', sla: '1440',
  });
  const { apiKey } = await request(projectPath + '/api-keys', 'POST', { name: 'Hoverseer worker' });
  if (typeof apiKey !== 'string' || !/^hitly_[A-Za-z0-9_-]{32}$/.test(apiKey)) throw new Error('Invalid API key');
  // Captured by the CLI and written atomically to the private .env, not printed.
  process.stdout.write('HITLY_PROJECT_ID=' + projectId + '\nHITLY_API_KEY=' + apiKey + '\n');
}

try {
  await main();
} catch {
  // Do not emit upstream response bodies, sessions, or credentials.
  console.error('HITLy initial setup failed. Check service readiness, account credentials and project conflicts, then retry docker up.');
  process.exitCode = 1;
}
