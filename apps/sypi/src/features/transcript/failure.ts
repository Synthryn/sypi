import type { FailureConfig } from "../../config/domains/failures.ts";
import type { ClientState } from "../../state/client-store.ts";
import { selectBlock, selectMessage } from "../../state/selectors.ts";

/** The text of every block of a message, one per line. */
export const joinBlocks = (state: ClientState, messageId: string): string =>
  (selectMessage(state, messageId)?.blockIds ?? [])
    .map((id) => selectBlock(state, id)?.text ?? "")
    .join("\n");

/** Whether the turn the failed reply belongs to ran any tool: only then may workspace effects be unknown. */
export function ranTools(state: ClientState, messageId: string): boolean {
  const ids = state.entities.sessions[selectMessage(state, messageId)?.sessionId ?? ""]?.messageIds;
  const at = ids?.indexOf(messageId) ?? -1;
  if (ids === undefined || at < 0) return false;
  const asked = ids.slice(0, at).findLastIndex((id) => selectMessage(state, id)?.role === "user");
  return ids
    .slice(asked + 1, at + 1)
    .some((id) => (selectMessage(state, id)?.toolCallIds.length ?? 0) > 0);
}

const OUTCOME_UNKNOWN = /Operation outcome unknown\. No automatic replay was attempted\.\s*/u;

/**
 * Whether a tool's effects are unknown after this failure: the session refuses further prompts and
 * only a fork or a new session goes on. The runtime sends the outcome only as its words (no title or
 * flag reaches the client), so the words are matched; a turn that ran no tool is a plain failure.
 */
export const outcomeUnknown = (raw: string, ran: boolean): boolean =>
  ran && OUTCOME_UNKNOWN.test(raw);

/**
 * What a failed turn says. The runtime words every failed request as an unknown outcome; that only
 * matters when tools ran, so a plain provider failure reads as one: the reason, and that Retry is safe.
 */
export function failureText(
  t: FailureConfig,
  facts: { readonly reason: string | undefined; readonly text: string; readonly ranTools: boolean },
): string {
  const raw = facts.reason ?? facts.text;
  if (facts.ranTools) return raw;
  const unknown = OUTCOME_UNKNOWN.test(raw);
  if (facts.reason === undefined && !unknown) return raw;
  const cleaned = raw
    .replace(OUTCOME_UNKNOWN, "")
    .replace(/^\s*Reason:\s*/u, "")
    .trim()
    .replace(/\.+$/u, "");
  return cleaned === "" ? t.plainBare : t.plain.replace("{reason}", cleaned);
}
