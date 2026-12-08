// Run inside the existing HITLy container; credentials arrive only on stdin.
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const base = 'http://localhost:3001';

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
  const signedIn = async response => response.ok &&
    Boolean(response.headers.get('set-auth-token') || (await response.json()).token);

  const signup = await auth('sign-up', { name: 'Hoverseer Admin', email, password });
  if (await signedIn(signup)) return;

  // Recover a successful signup whose completion flag was not saved.
  // Never claim an existing account by email alone or change its password/roles.
  if ([400, 409, 422].includes(signup.status) || signup.ok) {
    if (await signedIn(await auth('sign-in', { email, password }))) return;
  }
  throw new Error('Initial account not provisioned');
}

try {
  await main();
} catch {
  // Do not emit upstream response bodies, sessions, or credentials.
  console.error('HITLy initial account setup failed. Check service readiness and the credentials in .env, then retry docker up.');
  process.exitCode = 1;
}
