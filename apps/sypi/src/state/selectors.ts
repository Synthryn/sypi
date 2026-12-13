import type { ApprovalEntity, BlockEntity, MessageEntity, ToolCallEntity } from "./entities.ts";
import { EMPTY_SESSION_UI, type ClientState, type SessionUi } from "./client-store.ts";

const NONE: readonly never[] = [];

/** Entity selectors return the stored object itself: unchanged entities compare `===` across updates. */
export const selectMessage = (s: ClientState, id: string): MessageEntity | undefined =>
  s.entities.messages[id];
export const selectBlock = (s: ClientState, id: string): BlockEntity | undefined =>
  s.entities.blocks[id];
export const selectToolCall = (s: ClientState, id: string): ToolCallEntity | undefined =>
  s.entities.toolCalls[id];
export const selectMessageIds = (s: ClientState, sessionId: string): readonly string[] =>
  s.entities.sessions[sessionId]?.messageIds ?? NONE;
export const selectSessionUi = (s: ClientState, sessionId: string): SessionUi =>
  s.ui[sessionId] ?? EMPTY_SESSION_UI;
export const selectDraft = (s: ClientState, sessionId: string): string =>
  selectSessionUi(s, sessionId).draft;

/**
 * True while an approval or a question waits on the user, for a whole session or one tool call:
 * what waits on a person holds still instead of animating at full speed.
 */
export function selectWaiting(
  s: ClientState,
  scope: { readonly sessionId: string } | { readonly toolCallId: string },
): boolean {
  const { approvals, asks } = s.entities;
  if ("toolCallId" in scope) {
    const id = scope.toolCallId;
    for (const a of Object.values(approvals))
      if (a.status === "pending" && a.toolCallId === id) return true;
    for (const a of Object.values(asks)) if (a.status === "pending" && a.callId === id) return true;
    return false;
  }
  const id = scope.sessionId;
  for (const a of Object.values(approvals))
    if (a.status === "pending" && a.sessionId === id) return true;
  for (const a of Object.values(asks))
    if (a.status === "pending" && a.sessionId === id) return true;
  return false;
}

/** True while the session a message belongs to waits on the user. */
export function selectMessageWaiting(s: ClientState, messageId: string): boolean {
  const sessionId = s.entities.messages[messageId]?.sessionId;
  return sessionId !== undefined && selectWaiting(s, { sessionId });
}

/** Pending approvals of a session; pair with `shallowEqualArray` so an unchanged list keeps identity. */
export function selectPendingApprovals(
  s: ClientState,
  sessionId: string,
): readonly ApprovalEntity[] {
  const pending = Object.values(s.entities.approvals).filter(
    (approval) => approval.sessionId === sessionId && approval.status === "pending",
  );
  return pending.length === 0 ? NONE : pending;
}

export function shallowEqualArray<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((value, i) => Object.is(value, b[i])));
}
