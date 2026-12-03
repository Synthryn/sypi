import type { ForkConfig } from "../../config/domains/fork.ts";
import type { HandoffConfig } from "../../config/domains/handoff.ts";
import type { ClientState } from "../../state/client-store.ts";
import { conversation, newest } from "../handoff/model.ts";

/** What the summary request carries: the fork's own prompt and the conversation that came after the fork point. */
export interface BranchRequest {
  readonly instructions: string;
  readonly material: string;
}

/** A fork from an earlier message: the session it left and the message it ends at. */
export interface LeftBranch {
  readonly sessionId: string;
  readonly messageId: string;
}

/**
 * The request that summarizes what `left` left behind (the conversation after its message), cut to
 * the handoff's own size limit; `undefined` when nothing came after it.
 */
export function branchRequest(
  state: ClientState,
  left: LeftBranch,
  fork: ForkConfig,
  handoff: HandoffConfig,
): BranchRequest | undefined {
  const entries = conversation(state, left.sessionId, left.messageId);
  if (entries.length === 0) return undefined;
  return { instructions: fork.summaryPrompt, material: newest(entries, handoff.maxChars) };
}
