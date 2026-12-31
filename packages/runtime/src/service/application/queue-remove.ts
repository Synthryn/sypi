import type { RuntimeContext } from "./context.ts";
import { appendEvent } from "./session-state.ts";

type Entry = RuntimeContext["queue"] extends Map<string, infer Value> ? Value : never;

/** Takes a message that has not started out of the queue; the caller holds the queue. */
export async function removeQueued(ctx: RuntimeContext, entry: Entry): Promise<void> {
  const { scope, version } = entry.receipt;
  const { clientId, submissionId } = scope;
  entry.receipt = await ctx.journal.transitionQueue({
    scope,
    expectedVersion: version,
    state: "removed",
  });
  entry.lease?.release();
  entry.releaseCustomization?.();
  delete entry.releaseCustomization;
  delete entry.lease;
  ctx.pluginOwners.delete(JSON.stringify(scope));
  ctx.indexQueue(entry.receipt);
  const session = ctx.sessions.get(scope.identity.sessionId);
  const known = session?.projection.submissions.some(
    (submission) => submission.clientId === clientId && submission.submissionId === submissionId,
  );
  if (session !== undefined && known === true)
    appendEvent(session, { kind: "submission.removed", submissionId, clientId }, ctx.fanout);
  ctx.publishQueue();
}
