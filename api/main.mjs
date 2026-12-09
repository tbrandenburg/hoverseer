import { Client, Connection } from '@temporalio/client';
import { buildServer } from './server.mjs';
import { parseWorkspaceNamespaces, loadWorkspaceExecutions } from './execution.mjs';
import { loadCatalog } from './catalog.mjs';
import { ensureRunHistoryIndex } from './run-history-index.mjs';

const connection = Connection.lazy({
  address: process.env.TEMPORAL_ADDRESS ?? 'temporal:7233',
});
const namespace = process.env.TEMPORAL_NAMESPACE ?? 'default';
const client = new Client({ connection, namespace });
const port = Number(process.env.PORT ?? 8081);
const storageDir = process.env.ZIGFLOW_STORAGE_DIR ?? '/workflows';
const catalogFile = process.env.HOVERSEER_CATALOG ?? '/config/managed-workflows.yaml';
const mapping = parseWorkspaceNamespaces(process.env.HOVERSEER_WORKSPACE_NAMESPACES, namespace);
// Validate the legacy catalog as well, including on read-only preflight.
await loadCatalog(catalogFile, storageDir);
const historyNamespaces = new Set();
// A catalog preflight must remain read-only. Registration is idempotent and
// only attempted during opted-in Docker startup.
if (process.argv[2] !== '--check-catalog' && process.env.HOVERSEER_RUN_HISTORY === 'true' && mapping) {
  for (const ns of mapping.values()) {
    try {
      if (await ensureRunHistoryIndex(connection, ns)) historyNamespaces.add(ns);
    } catch { /* execution remains usable if optional visibility is unavailable */ }
    if (!historyNamespaces.has(ns)) console.warn('Recent runs unavailable for namespace ' + ns);
  }
}
const workspaceExecutions = await loadWorkspaceExecutions(mapping, {
  historyNamespaces,
  root: process.env.HOVERSEER_WORKSPACE_ROOT ?? '/workspace-data',
  deployedRoot: process.env.HOVERSEER_WORKSPACE_DEPLOYED_ROOT ?? '/workspace-deployed',
  createClient: namespace => new Client({ connection, namespace }),
});
// The operator preflight reads the same files and validates the same catalogs as
// startup, without binding a port or changing the running API or workers.
if (process.argv[2] === '--check-catalog') {
  const target = process.argv[3];
  if (target && ![...(mapping?.values() ?? [])].includes(target)) {
    throw Error('Workspace namespace is not configured: ' + target);
  }
  if (target && process.argv[4] === '--require-idle') {
    const scoped = new Client({ connection, namespace: target });
    const { count } = await connection.withDeadline(Date.now() + 5000,
      () => scoped.workflow.count("ExecutionStatus = 'Running'"));
    if (!Number.isSafeInteger(count) || count !== 0) throw Error('Workspace has active executions; finish them before reloading.');
  }
  console.log('Managed workflow catalogs are valid.');
  process.exit(0);
}
const app = await buildServer({
  client,
  storageDir,
  catalogFile,
  workspaceExecutions,
  workspaceStudioUrls: JSON.parse(process.env.HOVERSEER_WORKSPACE_STUDIO_URLS || '{}'),
  workspaceStudioInternalUrls: JSON.parse(process.env.HOVERSEER_WORKSPACE_STUDIO_INTERNAL_URLS || '{}'),
  token: process.env.HOVERSEER_API_TOKEN,
  sessionUrl: process.env.HITLY_URL ?? 'http://hotl:3001',
  logger: true,
  ui: {
    namespace,
    hitlyUrl: process.env.HOVERSEER_HITLY_URL || undefined,
    studioUrl: process.env.HOVERSEER_STUDIO_URL || undefined,
    temporalUrl: process.env.HOVERSEER_TEMPORAL_WEB_URL || undefined,
  },
  publicOrigin: process.env.HOVERSEER_PUBLIC_URL || `http://localhost:${port}`,
});
app.addHook('onClose', () => connection.close());
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => app.close().catch(error => app.log.error(error)));
}
await app.listen({ host: process.env.HOST ?? '0.0.0.0', port });
