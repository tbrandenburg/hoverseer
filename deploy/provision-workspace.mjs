// Explicit operator-only provisioning; no background controller or identity store.
import { readFileSync, writeFileSync, mkdirSync, existsSync, lstatSync, renameSync, unlinkSync, chmodSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { namespaceFor, workspaceEntries } from './workspaces.mjs';
import { validateHitlyBinding } from '../integrations/hitly/client.mjs';

const base = 'http://localhost:3001';
const id = process.argv[2];
const ns = namespaceFor(id);
const directory = 'workspace-data/' + ns;
const registry = '.workspaces/ids.json';
const secretFile = '.workspaces/' + ns + '.env';
const pending = '.workspaces/' + ns + '.pending';
const name = 'Hoverseer approvals (' + ns + ')';
const description = 'Managed by Hoverseer workspace provisioning';

function ensureDirectory(path, mode = 0o700) {
  if (!existsSync(path)) {
    mkdirSync(path, { mode });
    chmodSync(path, mode);
  }
  if (!lstatSync(path).isDirectory()) throw Error('Expected a real directory: ' + path);
}

function safeFile(path) {
  if (existsSync(path) && !lstatSync(path).isFile()) throw Error('Expected a regular file: ' + path);
}

function atomic(path, content) {
  const tmp = path + '.tmp-' + process.pid;
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
}

const composeArgs = ['compose', '-f', 'compose.yaml'];
function compose(...args) {
  execFileSync('docker', [...composeArgs, ...args], { stdio: ['ignore', 'ignore', 'inherit'], timeout: 120_000 });
}
function namespaceExists() {
  const result = spawnSync('docker', [...composeArgs, 'exec', '-T', 'temporal', 'temporal', 'operator', 'namespace',
    'describe', '--namespace', ns], { stdio: 'ignore', timeout: 30_000 });
  return result.status === 0;
}

async function provision() {
  // Password is read from stdin, never argv, the registry or process env.
  const [email, password] = readFileSync(0, 'utf8').split('\n');
  if (!email || !password) throw Error('HITLy credentials required');
  ensureDirectory('.workspaces');
  ensureDirectory('workspace-data', 0o755);
  for (const file of [registry, secretFile, pending]) safeFile(file);
  const ids = existsSync(registry) ? JSON.parse(readFileSync(registry, 'utf8')) : [];
  workspaceEntries(ids.includes(id) ? ids : [...ids, id]);

  const response = await fetch(base + '/api/auth/sign-in/email', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }), redirect: 'error', signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw Error('HITLy authentication failed');
  const token = response.headers.get('set-auth-token') || (await response.json()).token;
  if (typeof token !== 'string' || !token) throw Error('Missing HITLy session');
  const headers = { authorization: 'Bearer ' + token, origin: base, 'content-type': 'application/json', 'x-hitly-workspace-id': id };
  async function request(path, method = 'GET', body) {
    const r = await fetch(base + '/api/v1/' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw Error('HITLy provisioning HTTP ' + r.status);
    return r.json();
  }

  const workspace = await request('workspace');
  if (workspace.id !== id || !['owner', 'admin'].includes(workspace.role)) throw Error('Workspace administrator required');
  const registered = ids.includes(id);
  if (existsSync(directory) && !lstatSync(directory).isDirectory()) throw Error('Invalid workspace directory');
  const staged = existsSync(pending);
  if (!registered && !staged && (existsSync(directory) || existsSync(secretFile) || namespaceExists())) {
    throw Error('Unregistered existing workspace resources; refusing to adopt them');
  }
  if (registered && (!existsSync(directory) || !existsSync(secretFile) || !namespaceExists())) {
    throw Error('Existing workspace resources missing; refusing to recreate them');
  }
  if (!registered && !staged) writeFileSync(pending, id + '\n', { mode: 0o600, flag: 'wx' });

  let projectId, apiKey;
  if (existsSync(secretFile)) {
    const env = parseEnv(readFileSync(secretFile, 'utf8'));
    projectId = env.HITLY_PROJECT_ID;
    apiKey = env.HITLY_API_KEY;
    if (!projectId || !apiKey) throw Error('Existing credentials missing; refusing to rotate');
  } else {
    const { projects } = await request('projects');
    const matches = projects.filter(p => p.name === name);
    if (matches.length > 1 || (matches.length === 1 &&
      (matches[0].description !== description || matches[0].plugin !== 'temporal' || matches[0].status !== 'live' || !matches[0].canAdmin))) {
      throw Error('Conflicting HITLy project; refusing to modify it');
    }
    projectId = matches[0]?.id ?? (await request('projects', 'POST', { name, description, plugin: 'temporal' })).id;
    if (typeof projectId !== 'string' || !/^prj_[0-9a-f]{32}$/.test(projectId)) throw Error('Invalid project ID');
    await request('projects/' + projectId + '/config', 'PATCH', {
      name, description, address: 'temporal:7233', baseUrl: 'temporal:7233', namespace: ns, taskQueue: 'articleReview', sla: '1440',
    });
    apiKey = (await request('projects/' + projectId + '/api-keys', 'POST', { name: 'Hoverseer worker' })).apiKey;
    if (typeof apiKey !== 'string' || !/^hitly_[A-Za-z0-9_-]{32}$/.test(apiKey)) throw Error('Invalid API key');
    await validateHitlyBinding({ url: base, projectId, apiKey, workspaceId: id, namespace: ns });
    atomic(secretFile, 'HITLY_PROJECT_ID=' + projectId + '\nHITLY_API_KEY=' + apiKey + '\n');
  }
  // Existing registrations are validated but never silently repaired/reassigned.
  await validateHitlyBinding({ url: base, projectId, apiKey, workspaceId: id, namespace: ns });

  if (!registered) {
    if (!namespaceExists()) compose('exec', '-T', 'temporal', 'temporal', 'operator', 'namespace', 'create', '--namespace', ns);
    ensureDirectory(directory, 0o755);
    compose('run', '--rm', '--no-deps', '-T', '--volume', './' + directory + ':/workflows', 'workflow-seed',
      'sh', '-ec', 'sh /seed-workflows.sh; if [ ! -f /workflows/catalog.yaml ]; then cp /seed/catalog.yaml /workflows/catalog.yaml; fi; chown 1000:1000 /workflows/catalog.yaml');
    atomic(registry, JSON.stringify([...ids, id], null, 2) + '\n');
  }
  if (existsSync(pending)) unlinkSync(pending);
  console.log('Workspace resources ready: ' + ns);
}

try {
  await provision();
} catch (error) {
  // Never emit response bodies, subprocess command arguments, keys or sessions.
  console.error('Workspace provisioning failed. Check ownership, existing resource bindings and service readiness; retry without deleting existing data.');
  process.exitCode = 1;
}
