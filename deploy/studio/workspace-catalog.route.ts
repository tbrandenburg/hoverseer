import type { RequestHandler } from './$types';
import { readPublication, changePublication, createProject, PublicationError } from '#lib/hoverseer/publication.mjs';

// This route inherits Studio's per-request HITLy owner/admin authorization and
// same-origin write checks. There is no public API or privileged reload route.
function storage(): string {
  if (!process.env.HOVERSEER_STUDIO_NAMESPACE || process.env.HOVERSEER_STUDIO_NAMESPACE === 'default') {
    throw new PublicationError(403, 'Managed workspace Studio required');
  }
  return process.env.ZIGFLOW_STORAGE_DIR ?? '/workflows';
}
function failed(error: unknown): Response {
  if (error instanceof PublicationError) return Response.json({ message: error.message }, { status: error.status });
  console.error('Workspace catalog publication failed');
  return Response.json({ message: 'Saved catalog is unavailable' }, { status: 503 });
}
export const GET: RequestHandler = async () => {
  try {
    return Response.json(await readPublication(storage()), { headers: { 'cache-control': 'no-store' } });
  } catch (error) { return failed(error); }
};
export const POST: RequestHandler = async ({ request }) => {
  try {
    const body = await request.json();
    return Response.json(await (body.action === 'create' ? createProject(storage(), body) : changePublication(storage(), body)), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ message: 'Invalid JSON body' }, { status: 400 });
    return failed(error);
  }
};
