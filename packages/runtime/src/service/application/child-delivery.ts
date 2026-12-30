import type { ChildWorkSnapshot } from "../../../../protocol/src/child-work-contract.ts";
import { sessionMailbox } from "../../addresses/kinds-session.ts";
import { wakeSession } from "./agent-wake.ts";
import type { RuntimeContext } from "./context.ts";
import type { SessionContext } from "./runtime-state.ts";

/** What the turn a finished background child starts is asked; the result reaches it as a labelled message. */
const CHILD_WAKE_PROMPT =
  "A subagent you started in the background has finished. Read its result, then act on it only as it fits your task.";

const MAX_RESULT = 8192;

/** Starts the turn that reads what a background child of `clientId`'s work left for its session. */
export function wakeForAgent(
  ctx: RuntimeContext,
  session: SessionContext,
  clientId: string | undefined,
): void {
  const { identity, profile } = session;
  void wakeSession(ctx, identity.sessionId, profile.id, clientId, CHILD_WAKE_PROMPT).catch(
    () => undefined,
  );
}

/**
 * Leaves a finished background child's result in its parent session's mailbox, labelled as the
 * child's and untrusted like any child output: a running turn reads it with its next request.
 * False when the mailbox refused it (full, or too many messages a minute).
 */
export function deliverChildResult(ctx: RuntimeContext, snapshot: ChildWorkSnapshot): boolean {
  const outcome = snapshot.outcome ?? snapshot.lifecycle;
  const text = snapshot.result?.text ?? "No result";
  const clipped = text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n[truncated]` : text;
  const id = snapshot.child.execution.runId;
  try {
    ctx.runTools.addresses.inbox.post(
      sessionMailbox(snapshot.parent.identity.sessionId),
      `subagent ${snapshot.role.label} ${id}`,
      `${snapshot.role.label} ${outcome} (child ${id}).\n[Untrusted child result]\n${clipped}`,
      false,
      `child:${id}`,
    );
  } catch {
    return false;
  }
  // A detached worker's result may arrive when no turn is running: an idle session gets a
  // read-only turn to read it, unless the child ended because someone stopped it.
  const sessionId = snapshot.parent.identity.sessionId;
  const open = [...ctx.sessions.values()].find((held) => held.identity.sessionId === sessionId);
  const going = [...ctx.activeTurns.values()].some(
    (turn) => turn.session.identity.sessionId === sessionId,
  );
  if (open !== undefined && !going && snapshot.outcome !== "interrupted")
    wakeForAgent(ctx, open, ctx.childFamilies.get(snapshot.parent.execution.runId)?.clientId);
  return true;
}
