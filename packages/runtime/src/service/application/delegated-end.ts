import { closeStoppedConversation } from "../../context/request-conversation.ts";
import type { AdmittedSubmission } from "../../context/request-records.ts";
import type { ClientTurnDisplayResult } from "../../sessions/client-turn-peer.ts";
import type { SessionViewFailure } from "../../storage/session-views.ts";
import type { RuntimeContext } from "./context.ts";

/**
 * Closes a delegated turn that did not complete, so its session takes the next message. Only for a
 * turn whose agents are known to have ended. One that failed because its agent did ends the way the
 * agent did; any other failure, and a tool's, stays to be reconciled.
 */
export async function endDelegation(
  ctx: RuntimeContext,
  admitted: AdmittedSubmission,
  runId: string,
  observed: { rejection?: SessionViewFailure; detail?: string },
  outcome: ClientTurnDisplayResult | undefined,
): Promise<ClientTurnDisplayResult | undefined> {
  if (outcome?.status === "completed") return outcome;
  const closed = await closeStoppedConversation(ctx.journal, admitted);
  const { submissionId } = admitted.admission.scope;
  if (
    !closed ||
    outcome?.status !== "reconciliation-required" ||
    ctx.packageDelegations.get(submissionId)?.handoff
  )
    return outcome;
  const child = [...ctx.childSnapshots.values()].find(
    (entry) => entry.parent.execution.runId === runId,
  )?.child;
  // A role's fallback models each leave a view; the last one is how the agent ended.
  const end = child && ctx.views.loadSessionView(child.identity).at(-1);
  if (!end || end.status === "completed") return outcome;
  if (end.failure !== undefined) observed.rejection = end.failure;
  if (end.detail !== undefined) observed.detail = end.detail;
  return { ...outcome, status: end.status };
}
