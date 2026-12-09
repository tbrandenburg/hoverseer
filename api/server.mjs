import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import { loadCatalog, savedCatalogState, savedProjects } from './catalog.mjs';
import { accessCheck, bearerAuth, fastifyAuth, sessionCookie } from './auth.mjs';
import { withWorkspace, workspaceHeader, listWorkspaces } from './workspace.mjs';
import { RunError, workflowIdPattern } from './runs.mjs';
import { routeRuns } from './execution.mjs';
import { installWorkflowsUi } from './workflows-ui.mjs';
import { installMcp } from './mcp.mjs';
import { a2aOpenApiPaths, installA2a } from './a2a.mjs';

const error = {
  type: 'object',
  required: ['message'],
  properties: { message: { type: 'string' } },
};
const started = {
  type: 'object',
  required: ['workflowId', 'runId', 'statusUrl'],
  properties: {
    workflowId: { type: 'string' },
    runId: { type: 'string' },
    statusUrl: { type: 'string' },
  },
};
const execution = {
  type: 'object',
  required: ['workflowId', 'runId', 'workflow', 'status'],
  properties: {
    workflowId: { type: 'string' },
    runId: { type: 'string' },
    workflow: { type: 'string' },
    status: { type: 'string' },
    result: {},
  },
};
function sendRunError(request, reply, cause) {
  if (!(cause instanceof RunError)) throw cause;
  if (cause.status === 503) request.log.error({ err: cause }, 'Temporal request failed');
  return reply.code(cause.status).send({ message: cause.message });
}

export async function buildServer({
  client, storageDir, catalogFile, token, sessionUrl, workspaceExecutions = null, workspaceStudioUrls = {}, workspaceStudioInternalUrls = {}, logger = false, publicOrigin = 'http://localhost:8081', ui,
}) {
  const catalog = await loadCatalog(catalogFile, storageDir);
  const origin = new URL(publicOrigin);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.href !== `${origin.origin}/`) {
    throw new Error('HOVERSEER_PUBLIC_URL must be an HTTP(S) origin without a path');
  }
  const studioUrls = new Map();
  for (const [namespace, value] of Object.entries(workspaceStudioUrls)) {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== url.origin + '/') {
      throw Error('Workspace Studio URLs must be HTTP(S) origins');
    }
    studioUrls.set(namespace, url.origin);
  }
  const studioInternal = new Map();
  for (const [namespace, value] of Object.entries(workspaceStudioInternalUrls)) {
    const url = new URL(value);
    if (!studioUrls.has(namespace) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== url.origin + '/') {
      throw Error('Workspace Studio internal URLs must be configured HTTP(S) origins');
    }
    studioInternal.set(namespace, url.origin);
  }
  const app = Fastify({ logger, bodyLimit: 1024 * 1024 });
  app.decorateRequest('principal', null);
  const identity = accessCheck(token, { sessionUrl, origin: origin.origin, hitlyOrigin: ui?.hitlyUrl });
  const membership = withWorkspace(identity, { sessionUrl, hitlyOrigin: ui?.hitlyUrl });
  const runs = routeRuns(client, workspaceExecutions, ui?.namespace);
  const check = async (headers, options) => {
    const result = await membership(headers, options);
    if (!result.failure && runs.namespace(result.principal) === null) {
      return { failure: { status: 403, message: 'Workspace execution is not configured' } };
    }
    return result;
  };
  const auth = fastifyAuth(check, { allowCookie: true });
  const bearerOnly = fastifyAuth(check);
  app.removeContentTypeParser('text/plain');

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Hoverseer workflow API', version: '1.0.0' },
      components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
    },
    transformObject({ openapiObject }) {
      Object.assign(openapiObject.paths, a2aOpenApiPaths);
      return openapiObject;
    },
    transform({ schema, url, route }) {
      // Publish Zigflow's JSON Schema without compiling a second validator or changing input.
      const body = route.config?.workflowInputSchema;
      return { schema: body === undefined ? schema : { ...schema, body }, url };
    },
  });

  app.get('/openapi.json', {
    schema: {
      operationId: 'getOpenApi',
      summary: 'Discover the Hoverseer HTTP API',
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async () => app.swagger());

  app.get('/v1/me', { onRequest: fastifyAuth(membership, { allowCookie: true }), schema: { hide: true } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      ...request.principal,
      executionNamespace: runs.namespace(request.principal),
      workspaceExecution: workspaceExecutions !== null,
      studioUrl: request.principal.kind === 'user' && ['owner', 'admin'].includes(request.principal.workspace.role) && workspaceExecutions !== null
        ? studioUrls.get(runs.namespace(request.principal)) ?? null : null,
    };
  });

  const discoverWorkspaces = listWorkspaces(identity, { sessionUrl, hitlyOrigin: ui?.hitlyUrl });
  app.get('/v1/workspaces', { schema: { hide: true } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const result = await discoverWorkspaces(request.headers);
    if (result.failure) return reply.code(result.failure.status).send({ message: result.failure.message });
    return { workspaces: result.workspaces.map(workspace => ({
      ...workspace, configured: workspaceExecutions === null || workspaceExecutions.has(workspace.id),
    })) };
  });

  // A Studio instance asks about its own fixed namespace. Resolve its
  // workspace ID from the same configuration as execution routing; a client
  // header or an unrelated active-workspace cookie cannot change that target.
  async function studioAccess(request, reply, includeContext = false) {
    reply.header('Cache-Control', 'no-store');
    const entry = [...(workspaceExecutions ?? [])].find(([, value]) => value.namespace === request.params.namespace);
    if (!entry) return reply.code(403).send({ message: 'Studio workspace is not configured' });
    const [workspaceId] = entry;
    const result = await membership({ cookie: request.headers.cookie, [workspaceHeader]: workspaceId }, { allowCookie: true });
    if (result.failure) return reply.code(result.failure.status).send({ message: result.failure.message });
    if (result.principal.kind !== 'user' || result.principal.workspace.id !== workspaceId ||
        !['owner', 'admin'].includes(result.principal.workspace.role)) {
      return reply.code(403).send({ message: 'Studio access denied' });
    }
    if (includeContext) return { workspace: result.principal.workspace };
    return reply.code(204).send();
  }
  app.get('/v1/studio-access/:namespace', { schema: { hide: true } }, (request, reply) => studioAccess(request, reply));
  app.get('/v1/studio-context/:namespace', { schema: { hide: true } }, (request, reply) => studioAccess(request, reply, true));

  // Public discovery remains the legacy contract; authenticated workspace
  // discovery uses the selected workspace's loaded definitions and schemas.
  const catalogEntries = entries => entries.map(({ name, title, summary, project, revision, version }) => ({
    name, title, summary, project, revision, version, startUrl: '/v1/workflows/' + name + '/runs',
  }));
  app.get('/v1/workspace/workflows', { onRequest: auth, schema: { hide: true } }, async request => {
    const entry = request.principal.kind === 'user' ? workspaceExecutions?.get(request.principal.workspace.id) : undefined;
    const entries = entry?.catalog ?? catalog;
    return catalogEntries(entries).map((item, index) => ({
      ...item, inputSchema: entries[index].inputSchema,
      ...(entry && { startUrl: '/v1/workspace/workflows/' + item.name + '/runs' }),
    }));
  });

  app.post('/v1/workspace/workflows/:name/runs', {
    onRequest: auth,
    schema: {
      hide: true, body: {},
      headers: { type: 'object', properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 200 } } },
    },
  }, async (request, reply) => {
    if (request.body === undefined) return reply.code(400).send({ message: 'A JSON request body is required' });
    try {
      const result = await runs.startWorkspace(request.params.name, request.body, request.headers['idempotency-key'], request.principal);
      return reply.header('Location', result.statusUrl).code(202).send(result);
    } catch (cause) {
      return sendRunError(request, reply, cause);
    }
  });

  // Only proxy the fixed catalog route to the Studio bound to the authenticated
  // workspace. Studio independently rechecks its own live owner/admin access.
  app.route({
    method: ['GET', 'POST'], url: '/v1/workspace/authoring',
    onRequest: auth, schema: { hide: true },
    handler: async (request, reply) => {
      const principal = request.principal;
      const cookie = sessionCookie(request.headers.cookie);
      if (principal.kind !== 'user' || !cookie || request.headers.authorization !== undefined ||
          !['owner', 'admin'].includes(principal.workspace.role) || workspaceExecutions === null) {
        return reply.code(403).send({ message: 'Managed workspace author session required' });
      }
      const ns = runs.namespace(principal);
      const target = studioInternal.get(ns);
      if (!target) return reply.code(503).send({ message: 'Workspace authoring endpoint is not configured' });
      try {
        const response = await fetch(new URL('/api/hoverseer/catalog', target), {
          method: request.method, redirect: 'error', cache: 'no-store',
          headers: { cookie, origin: studioUrls.get(ns), ...(request.method === 'POST' ? { 'content-type': 'application/json' } : {}) },
          ...(request.method === 'POST' ? { body: JSON.stringify(request.body) } : {}),
          signal: AbortSignal.timeout(15000),
        });
        return reply.code(response.status).send(await response.json());
      } catch {
        return reply.code(503).send({ message: 'Workspace authoring is unavailable. Reopen the inventory and retry.' });
      }
    },
  });

  app.get('/v1/workspace/projects', { onRequest: auth, schema: { hide: true } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const principal = request.principal;
    if (principal.kind !== 'user' || !['owner', 'admin'].includes(principal.workspace.role)) {
      return reply.code(403).send({ message: 'Workspace administrator required' });
    }
    const entry = workspaceExecutions?.get(principal.workspace.id);
    // In managed mode auth already rejects unprovisioned workspaces.
    if (workspaceExecutions !== null && !entry?.directory) {
      return reply.code(403).send({ message: 'Workspace execution is not configured' });
    }
    try {
      return await savedProjects(entry?.catalog ?? catalog, entry?.directory ?? storageDir);
    } catch {
      return reply.code(503).send({ message: 'Saved projects are unavailable' });
    }
  });

  app.get('/v1/workspace/deployment', { onRequest: auth, schema: { hide: true } }, async (request, reply) => {
    const principal = request.principal;
    if (principal.kind !== 'user' || !['owner', 'admin'].includes(principal.workspace.role)) {
      return reply.code(403).send({ message: 'Workspace administrator required' });
    }
    const entry = workspaceExecutions?.get(principal.workspace.id);
    if (!entry?.directory) return reply.code(404).send({ message: 'Workspace deployment status unavailable' });
    return { state: await savedCatalogState(entry.catalog, entry.directory + '/catalog.yaml', entry.directory) };
  });

  app.get('/v1/workspace/runs', { onRequest: auth, schema: { hide: true } }, async (request, reply) => {
    try {
      return await runs.recent(request.principal);
    } catch (cause) {
      return sendRunError(request, reply, cause);
    }
  });

  app.get('/v1/workflows', {
    schema: {
      operationId: 'listWorkflows',
      summary: 'List workflows enabled for HTTP calls',
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'title', 'startUrl', 'project', 'revision'],
            properties: {
              name: { type: 'string' },
              title: { type: 'string' },
              summary: { type: 'string' },
              startUrl: { type: 'string' },
              project: { type: 'string' },
              revision: { type: 'string' },
              version: { type: 'string' },
            },
          },
        },
      },
    },
  }, async () => catalogEntries(catalog));

  for (const workflow of catalog) {
    app.post(`/v1/workflows/${workflow.name}/runs`, {
      onRequest: auth,
      config: { workflowInputSchema: workflow.inputSchema },
      schema: {
        operationId: `start-${workflow.name}`,
        summary: `Start ${workflow.title}`,
        description: workflow.summary,
        security: bearerAuth,
        body: {},
        headers: {
          type: 'object',
          properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 200 } },
        },
        response: {
          202: { ...started, headers: { Location: { type: 'string', description: 'Status URL for this execution' } } },
          400: error, 401: error, 403: error, 404: error, 409: error, 413: error, 415: error, 503: error,
        },
      },
    }, async (request, reply) => {
      if (request.body === undefined) {
        return reply.code(400).send({ message: 'A JSON request body is required' });
      }
      try {
        const result = await runs.start(workflow, request.body, request.headers['idempotency-key'], request.principal);
        return reply.header('Location', result.statusUrl).code(202).send(result);
      } catch (cause) {
        return sendRunError(request, reply, cause);
      }
    });
  }

  app.get('/v1/runs/:workflowId', {
    onRequest: auth,
    schema: {
      operationId: 'getRun',
      summary: 'Read run status and completed output',
      security: bearerAuth,
      params: {
        type: 'object',
        required: ['workflowId'],
        properties: { workflowId: { type: 'string', pattern: workflowIdPattern } },
      },
      response: { 200: execution, 400: error, 401: error, 403: error, 404: error, 503: error },
    },
  }, async (request, reply) => {
    try {
      return await runs.get(request.params.workflowId, request.principal);
    } catch (cause) {
      return sendRunError(request, reply, cause);
    }
  });

  installWorkflowsUi(app, ui);
  installMcp(app, { catalog, runs, auth: bearerOnly, hostname: origin.hostname });
  await installA2a(app, { catalog, runs, check, origin: origin.origin });

  return app;
}
