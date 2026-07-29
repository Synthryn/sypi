/**
 * sypi-core/tui/escape — the Escape ladder, resolved once as a total function.
 *
 * Escape already carries two meanings that were about to collide. Single
 * Escape stops the in-flight request or the running shell command; double
 * Escape on an empty editor opens session navigation, and which navigation is
 * a shipped, user-configurable setting. Binding "stop everything" to a second
 * Escape would have quietly taken that gesture away from the people using it.
 *
 * So it is not bound there. Global abort stays on single Escape, which is
 * already where "stop" lives — what widens is its reach, from the request and
 * the shell command to every scope in the cancellation tree. Double Escape is
 * untouched and keeps its setting.
 *
 * The one behavioural change that follows: while anything is running, Escape
 * stops it, so the double-Escape gesture is unreachable until nothing is. That
 * is the correct reading of the key — a user pressing Escape over running work
 * means stop — and {@link EscapeContext.cancellableLive} is how a caller scopes
 * "running" to the foreground turn if the profile says so.
 */

/** The shipped double-Escape setting: which navigation a second Escape opens. */
export type DoubleEscapeAction = "tree" | "fork" | "none";

/** How long a second Escape still counts as a double press. */
export const DOUBLE_ESCAPE_WINDOW_MS = 500;

export interface EscapeContext {
  /**
   * Anything the abort tree can still stop. Widened from the request and the
   * shell command; a caller honouring a foreground-only profile passes the
   * count of this turn's scopes rather than the session's.
   */
  readonly cancellableLive: boolean;
  /** The editor is in shell-command mode and would leave it. */
  readonly bashMode: boolean;
  /** The editor holds no text. Only then does the double-Escape gesture arm. */
  readonly editorEmpty: boolean;
  readonly doubleEscapeAction: DoubleEscapeAction;
  /** Milliseconds since the last Escape, or `Infinity` when there was none. */
  readonly sinceLastEscapeMs: number;
}

export type EscapeOutcome =
  | { readonly kind: "abort" }
  | { readonly kind: "exit-bash-mode" }
  | { readonly kind: "arm-double" }
  | { readonly kind: "navigate"; readonly to: "tree" | "fork" }
  | { readonly kind: "none" };

/**
 * The ladder, in precedence order. Rungs 2 to 5 are today's behaviour
 * unchanged; rung 1 is the widened one.
 */
export function resolveEscape(context: EscapeContext): EscapeOutcome {
  if (context.cancellableLive) return { kind: "abort" };
  if (context.bashMode) return { kind: "exit-bash-mode" };
  if (!context.editorEmpty) return { kind: "none" };
  if (context.doubleEscapeAction === "none") return { kind: "none" };
  if (context.sinceLastEscapeMs < DOUBLE_ESCAPE_WINDOW_MS) {
    return { kind: "navigate", to: context.doubleEscapeAction };
  }
  return { kind: "arm-double" };
}

/**
 * How far Escape's abort reaches. `session` stops everything the session
 * started, detached background work included; `foreground` leaves work that
 * outlived its turn alone, so a user with long-running background agents can
 * still reach the double-Escape gesture.
 */
export type AbortReach = "session" | "foreground";

export const DEFAULT_ABORT_REACH: AbortReach = "session";
