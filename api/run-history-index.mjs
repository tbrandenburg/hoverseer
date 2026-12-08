import { runOwnerAttribute } from './runs.mjs';

// Temporal's IndexedValueType INDEXED_VALUE_TYPE_KEYWORD = 2.
// Only the local Docker operator opts in; never register attributes on a remote
// server unless the operator explicitly enables this feature.
const keyword = 2;
export async function ensureRunHistoryIndex(connection, namespace) {
  const operation = fn => connection.withDeadline(Date.now() + 10000, fn);
  const list = () => operation(() => connection.operatorService.listSearchAttributes({ namespace }));
  const existing = (await list()).customAttributes?.[runOwnerAttribute];
  if (existing === keyword) return true;
  if (existing !== undefined) return false;
  try {
    await operation(() => connection.operatorService.addSearchAttributes({
      namespace, searchAttributes: { [runOwnerAttribute]: keyword },
    }));
  } catch {
    // A concurrent operator may have registered it. Verify, never overwrite.
  }
  return (await list()).customAttributes?.[runOwnerAttribute] === keyword;
}
