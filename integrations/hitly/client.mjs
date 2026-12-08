export function approvalDetails(input) {
  const { title, context, payload } = input ?? {};
  if (typeof title !== 'string' || !title.trim() || title.length > 160
      || (context !== undefined && typeof context !== 'string')
      || (payload !== undefined && (payload === null || typeof payload !== 'object' || Array.isArray(payload)))) {
    return null;
  }
  return { actionName: title.trim(), contextMarkdown: context, args: payload ?? {} };
}

export class HitlyRequestError extends Error {
  constructor(status) {
    super(`HITLy returned HTTP ${status}`);
    this.status = status;
  }
}

export function createHitlyClient({
  url = process.env.HITLY_URL ?? 'http://hotl:3001',
  projectId = process.env.HITLY_PROJECT_ID,
  apiKey = process.env.HITLY_API_KEY,
  temporalAddress = process.env.TEMPORAL_ADDRESS ?? 'temporal:7233',
} = {}) {
  const endpoint = new URL('/api/v1/approvals', url);
  const configured = Boolean(projectId && apiKey);

  async function request({ workflowId, namespace, idempotencyKey }, details, cancellation) {
    if (!configured) throw new Error('Configure the HITLy project and API key');
    const timeout = AbortSignal.timeout(8000);
    const approval = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: cancellation ? AbortSignal.any([timeout, cancellation]) : timeout,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify({
        plugin: 'temporal',
        projectId,
        workflowId,
        address: temporalAddress,
        namespace,
        ...details,
      }),
    });
    if (!approval.ok) {
      await approval.body?.cancel();
      throw new HitlyRequestError(approval.status);
    }
    const result = await approval.json();
    if (typeof result?.id !== 'string' || !result.id) {
      throw new Error('HITLy response did not contain an approval ID');
    }
    return { approvalId: result.id };
  }

  return { configured, request };
}

/** Verify an ingest key belongs to the expected HITLy workspace and Temporal binding. */
export async function validateHitlyBinding({
  url = 'http://hotl:3001', projectId, apiKey, workspaceId, namespace,
  temporalAddress = 'temporal:7233', fetchImpl = fetch,
}) {
  if (!/^ws_[0-9a-f]{32}$/.test(workspaceId ?? '') || namespace !== workspaceId.replace('_', '-') ||
      !/^prj_[0-9a-f]{32}$/.test(projectId ?? '') || !/^hitly_[A-Za-z0-9_-]{32}$/.test(apiKey ?? '')) {
    throw new Error('Invalid workspace approval binding');
  }
  try {
    const response = await fetchImpl(new URL('/api/v1/projects/' + projectId + '/binding', url), {
      headers: { authorization: 'Bearer ' + apiKey }, redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Binding request refused');
    const actual = await response.json();
    if (actual.projectId !== projectId || actual.workspaceId !== workspaceId || actual.namespace !== namespace ||
        actual.plugin !== 'temporal' || actual.status !== 'live' || actual.address !== temporalAddress) {
      throw new Error('Binding mismatch');
    }
  } catch {
    throw new Error('HITLy workspace approval binding could not be verified');
  }
}
