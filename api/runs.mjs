import { createHash, randomUUID } from 'node:crypto';
import { WorkflowExecutionAlreadyStartedError, WorkflowFailedError, WorkflowNotFoundError } from '@temporalio/client';
import stringify from 'json-stable-stringify';

export const workflowIdPattern = '^hoverseer-[a-f0-9]{48}$';
const workflowIdRegex = new RegExp(workflowIdPattern);

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

export class RunError extends Error {
  constructor(status, message, cause) {
    super(message, { cause });
    this.status = status;
  }
}

export const runOwnerAttribute = 'HoverseerRunOwner';
export const runOwnerKey = principal => hash(JSON.stringify([principal.id, principal.workspace.id]));

export function createRuns(client, { history = false } = {}) {
  const workflows = client.workflow;
  const temporal = operation => client.connection.withDeadline(Date.now() + 5000, operation);
  const unavailable = cause => new RunError(503, 'The workflow service is unavailable', cause);
  const notFound = () => new RunError(404, 'Run not found');

  async function describe(workflowId, principal) {
    if (!workflowIdRegex.test(workflowId)) throw notFound();
    try {
      const run = await temporal(() => workflows.getHandle(workflowId).describe());
      if (typeof run.memo?.hoverseerWorkflow === 'string'
          && (principal.kind === 'service' || (run.memo.hoverseerUserId === principal.id
            && (run.memo.hoverseerWorkspaceId === undefined || run.memo.hoverseerWorkspaceId === principal.workspace.id)))) return run;
    } catch (cause) {
      if (!(cause instanceof WorkflowNotFoundError)) throw unavailable(cause);
    }
    throw notFound();
  }

  async function start(workflow, input, idempotencyKey, principal) {
    const key = idempotencyKey ?? randomUUID();
    // Preserve legacy service IDs. User retries are scoped to their verified workspace.
    const scope = principal.kind === 'user'
      ? ['user', principal.id, principal.workspace.id, workflow.name, key] : [workflow.name, key];
    const workflowId = `hoverseer-${hash(JSON.stringify(scope)).slice(0, 48)}`;
    const requestHash = hash(stringify(input));
    let runId;
    try {
      const run = await temporal(() => workflows.start(workflow.type, {
        args: [input],
        taskQueue: workflow.taskQueue,
        workflowId,
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
        ...(history && principal.kind === 'user' && {
          searchAttributes: { [runOwnerAttribute]: [runOwnerKey(principal)] },
        }),
        memo: {
          hoverseerWorkflow: workflow.name, hoverseerRequestHash: requestHash,
          ...(principal.kind === 'user' && {
            hoverseerUserId: principal.id, hoverseerWorkspaceId: principal.workspace.id,
          }),
        },
      }));
      runId = run.firstExecutionRunId;
    } catch (cause) {
      if (!idempotencyKey || !(cause instanceof WorkflowExecutionAlreadyStartedError)) throw unavailable(cause);
      const run = await describe(workflowId, principal);
      if (run.memo.hoverseerWorkflow !== workflow.name || run.memo.hoverseerRequestHash !== requestHash) {
        throw new RunError(409, 'The idempotency key was used with different input');
      }
      runId = run.runId;
    }
    return { workflowId, runId, statusUrl: `/v1/runs/${workflowId}` };
  }

  async function get(workflowId, principal) {
    const run = await describe(workflowId, principal);
    const response = {
      workflowId, runId: run.runId, workflow: run.memo.hoverseerWorkflow, status: run.status.name,
    };
    if (run.status.name === 'COMPLETED') {
      try {
        response.result = await temporal(() => workflows.getHandle(workflowId, run.runId).result({ followRuns: false }));
      } catch (cause) {
        throw unavailable(cause);
      }
    }
    return response;
  }

  async function wait(workflowId, signal, principal) {
    await describe(workflowId, principal);
    try {
      await client.connection.withAbortSignal(signal, () => workflows.getHandle(workflowId).result());
    } catch (cause) {
      // A failed business execution still has a readable terminal status.
      if (!(cause instanceof WorkflowFailedError)) throw unavailable(cause);
    }
    return get(workflowId, principal);
  }

  async function cancel(workflowId, principal) {
    const run = await describe(workflowId, principal);
    if (run.status.name !== 'RUNNING') throw new RunError(409, 'This run cannot be canceled');
    try {
      await temporal(() => workflows.getHandle(workflowId, run.runId).cancel());
    } catch (cause) {
      if (!(cause instanceof WorkflowNotFoundError)) throw unavailable(cause);
      throw new RunError(409, 'This run can no longer be canceled');
    }
    return get(workflowId, principal);
  }

  async function recent(principal) {
    if (principal.kind !== 'user') throw new RunError(403, 'A user workspace is required');
    if (!history) throw new RunError(503, 'Recent runs are not available in this deployment');
    try {
      return await temporal(async () => {
        const items = [];
        let inspected = 0;
        // Exact server-side visibility filter; values are hashes, never user-supplied query text.
        const query = runOwnerAttribute + " = '" + runOwnerKey(principal) + "'";
        for await (const run of workflows.list({ query, pageSize: 25 })) {
          inspected++;
          if (workflowIdRegex.test(run.workflowId) && typeof run.memo?.hoverseerWorkflow === 'string' &&
              run.memo.hoverseerUserId === principal.id && run.memo.hoverseerWorkspaceId === principal.workspace.id) {
            items.push({ workflowId: run.workflowId, workflow: run.memo.hoverseerWorkflow,
              status: run.status.name, startTime: run.startTime.toISOString() });
          }
          if (items.length >= 20 || inspected >= 50) break;
        }
        return items;
      });
    } catch (cause) {
      throw unavailable(cause);
    }
  }

  return { start, get, wait, cancel, recent };
}
