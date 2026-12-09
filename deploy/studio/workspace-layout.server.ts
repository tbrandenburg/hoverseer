import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ request }) => {
  const workspaceNamespace = process.env.HOVERSEER_STUDIO_NAMESPACE ?? '';
  const fallback = process.env.HOVERSEER_WORKFLOWS_URL ?? 'http://localhost:8081/workflows';
  if (!workspaceNamespace) return { workspaceNamespace, workspaceName: '', workflowsUrl: fallback };
  const cookie = (request.headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .filter(part => /^(?:__Secure-)?better-auth\.session_token=/.test(part)).join('; ');
  const endpoint = new URL('/v1/studio-context/' + encodeURIComponent(workspaceNamespace),
    process.env.HOVERSEER_AUTH_URL ?? 'http://api:8081');
  const response = await fetch(endpoint, { headers: { cookie }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Workspace context unavailable');
  const { workspace } = await response.json();
  if (typeof workspace?.name !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(workspace?.id ?? '')) {
    throw new Error('Invalid workspace context');
  }
  return { workspaceNamespace, workspaceName: workspace.name,
    workflowsUrl: new URL('/w/' + workspace.id + '/workflows', fallback).href };
};
