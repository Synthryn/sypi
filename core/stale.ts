/**
 * core/stale — narrow detection of SyPi's stale-context guard: after a session
 * replacement, any captured extension API/context throws on use. Code that may resume on
 * a stale ctx probes with `isStaleContextError` and bails silently.
 */

/** Substring of SyPi's stale-guard message (dist/core/extensions/runner.js `invalidate`). */
const STALE_MARKER = "stale after session replacement";

export function isStaleContextError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(STALE_MARKER);
}
