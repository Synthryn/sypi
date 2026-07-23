/**
 * core/stale — narrow detection of Pi's stale-context guard: after a session
 * replacement, any captured `pi`/`ctx` throws on use. Code that may resume on
 * a stale ctx probes with `isStaleContextError` and bails silently.
 */

/** Substring of Pi's stale-guard message (dist/core/extensions/runner.js `invalidate`). */
const STALE_MARKER = "stale after session replacement";

export function isStaleContextError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(STALE_MARKER);
}
