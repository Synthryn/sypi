import type { FailureConfig } from "../../config/domains/failures.ts";
import type { ClientState } from "../../state/client-store.ts";
import { selectBlock, selectMessage } from "../../state/selectors.ts";
import { fill } from "../../text/template.ts";

export const joinBlocks = (state: ClientState, messageId: string): string =>
  (selectMessage(state, messageId)?.blockIds ?? [])
    .map((id) => selectBlock(state, id)?.text ?? "")
    .join("\n");

export const sessionMessageIds = (
  state: ClientState,
  messageId: string,
): readonly string[] | undefined =>
  state.entities.sessions[selectMessage(state, messageId)?.sessionId ?? ""]?.messageIds;

/** Whether the turn the failed reply belongs to ran any tool: only then may workspace effects be unknown. */
export function ranTools(state: ClientState, messageId: string): boolean {
  const ids = sessionMessageIds(state, messageId);
  const at = ids?.indexOf(messageId) ?? -1;
  if (ids === undefined || at < 0) return false;
  const asked = ids.slice(0, at).findLastIndex((id) => selectMessage(state, id)?.role === "user");
  return ids
    .slice(asked + 1, at + 1)
    .some((id) => (selectMessage(state, id)?.toolCallIds.length ?? 0) > 0);
}

/** Whether nothing follows this message in its session: only then does a crash's cut-off turn still stand last. */
export function isLastMessage(state: ClientState, messageId: string): boolean {
  return sessionMessageIds(state, messageId)?.at(-1) === messageId;
}

/** Tool calls of the cut-off turn with no recorded result: their effects are unknown, so they are named, never replayed. */
export function interruptedPrompt(state: ClientState, messageId: string, template: string): string {
  const ids = sessionMessageIds(state, messageId);
  const at = ids?.indexOf(messageId) ?? -1;
  const asked =
    ids
      ?.slice(0, Math.max(at, 0))
      .findLastIndex((id) => selectMessage(state, id)?.role === "user") ?? -1;
  const calls = (ids?.slice(asked + 1, Math.max(at, 0)) ?? [])
    .flatMap((id) => selectMessage(state, id)?.toolCallIds ?? [])
    .flatMap((id) => {
      const call = state.entities.toolCalls[id];
      return call?.status === "unknown"
        ? [`- ${call.name} (${call.original?.effectId ?? call.id})`]
        : [];
    });
  return template.replace(
    "{tools}",
    calls.length === 0
      ? ""
      : ` These tool calls have no recorded result, so what they did is unknown:\n${calls.join("\n")}\n`,
  );
}

const OUTCOME_UNKNOWN = /Operation outcome unknown\. No automatic replay was attempted\.\s*/u;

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
  return cleaned === "" ? t.plainBare : fill(t.plain, { reason: cleaned });
}
