import type { SessionForkLink } from "../../../../packages/protocol/src/session-fork.ts";

export type { SessionForkLink };

/** The session served after a fork, with the start of the message it ends at, or why it did not fork. */
export type ForkSwitch =
  | { readonly ok: true; readonly sessionId: string; readonly excerpt: string }
  | { readonly ok: false; readonly reason: string };

export interface ForkRequest {
  /** `user-<id>` or `assistant-<id>` as the transcript names it; absent forks from the last finished reply. */
  readonly messageId?: string;
  /** Name of the new session. */
  readonly name: string;
  /** How much of the message the runtime keeps with the fork link. */
  readonly excerptChars: number;
}

/** Forking: the active session's history through one message becomes a new session, which is then served. */
export interface ForkControl {
  /** Refuses, saying why, while a run is active or when the runtime cannot fork. */
  fork(request: ForkRequest): Promise<ForkSwitch>;
  /** Where each forked session came from. */
  links(): Promise<readonly SessionForkLink[]>;
}
