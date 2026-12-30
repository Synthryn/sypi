import type { RuntimeContext } from "./context.ts";

/** Woken turns remembered at once; one forgotten belongs to no window. */
const WOKEN_KEPT = 1000;

/** Remembers that `submissionId`, a turn no person sent, works for the window `clientId`. */
export function wokenFor(ctx: RuntimeContext, submissionId: string, clientId: string): void {
  ctx.wokenFor.set(submissionId, clientId);
  if (ctx.wokenFor.size > WOKEN_KEPT)
    ctx.wokenFor.delete(ctx.wokenFor.keys().next().value as string);
}

/**
 * The client whose work a run is: the one that sent its message or, for a turn started by an agent
 * or a command, the one whose turn had started those. An agent works for its parent's client.
 */
export function clientOfRun(
  ctx: RuntimeContext,
  scope: { readonly clientId: string; readonly submissionId: string },
  runId?: string,
): string {
  let root = runId;
  while (root !== undefined) {
    const parent = ctx.childSnapshots.get(root)?.parent.execution.runId;
    if (parent === undefined) break;
    root = parent;
  }
  const family = root === undefined ? undefined : ctx.childFamilies.get(root);
  return family?.clientId ?? ctx.wokenFor.get(scope.submissionId) ?? scope.clientId;
}
