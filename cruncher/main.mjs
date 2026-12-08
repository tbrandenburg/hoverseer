import { NativeConnection, Worker } from '@temporalio/worker';
import { createActivities, taskQueue } from '../nodes/index.mjs';
import { loadHitlyCredentials } from './infisical.mjs';
import { createHitlyClient, validateHitlyBinding } from '../integrations/hitly/client.mjs';

// Validate generated bindings before polling, and before each approval so
// rotated Infisical credentials cannot silently cross workspace boundaries.
const initial = await loadHitlyCredentials();
const workspaceId = process.env.HOVERSEER_HITLY_WORKSPACE_ID;
const namespace = process.env.TEMPORAL_NAMESPACE ?? 'default';
const credentials = values => ({
  projectId: values.projectId ?? process.env.HITLY_PROJECT_ID,
  apiKey: values.apiKey ?? process.env.HITLY_API_KEY,
});
const validate = values => validateHitlyBinding({ ...credentials(values), workspaceId, namespace });
if (workspaceId) await validate(initial);
const hitly = workspaceId || initial.projectId ? {
  async request(...args) {
    const current = initial.projectId ? await loadHitlyCredentials() : initial;
    if (workspaceId) await validate(current);
    return createHitlyClient(credentials(current)).request(...args);
  },
} : createHitlyClient();
const activities = createActivities(hitly);
const connection = await NativeConnection.connect({
  address: process.env.TEMPORAL_ADDRESS ?? 'temporal:7233',
});
try {
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    activities,
  });
  await worker.run();
} finally {
  await connection.close();
}
