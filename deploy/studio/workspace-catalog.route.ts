import type { RequestHandler } from './$types';
import { validateWorkflow } from '#lib/schema/validate.js';
import { readPublication, changePublication, createProject, exportProject, PublicationError } from '#lib/hoverseer/publication.mjs';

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
export const GET: RequestHandler = async ({ url }) => {
  try {
    if (url.searchParams.has('export')) {
      const project = url.searchParams.get('export');
      const source = await exportProject(storage(), project);
      return new Response(source, { headers: { 'cache-control': 'no-store', 'content-type': 'application/yaml; charset=utf-8', 'content-disposition': `attachment; filename="${project}.yaml"`, 'x-content-type-options': 'nosniff' } });
    }
    return Response.json(await readPublication(storage()), { headers: { 'cache-control': 'no-store' } });
  } catch (error) { return failed(error); }
};
export const POST: RequestHandler = async ({ request }) => {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PublicationError(400, 'Invalid request body');
    const result = body.action === 'create' ? await createProject(storage(), body, (definition: unknown) => {
      const validation = validateWorkflow(definition);
      if (!validation.valid) throw new PublicationError(422, 'Invalid workflow: ' + validation.errors.slice(0, 3).map(error => error.message).join('; '));
    }) : await changePublication(storage(), body);
    return Response.json(result, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ message: 'Invalid JSON body' }, { status: 400 });
    return failed(error);
  }
};
