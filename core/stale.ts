/**
 * core/stale — narrow detection of Pi's stale-context guard.
 *
 * THE PATTERN for extensions holding `pi`/`ctx` across session replacement.
 * A replacement (`ctx.reload()`, `ctx.switchSession()`, `ctx.newSession()`,
 * `ctx.fork()`) invalidates the OLD extension runtime: afterwards EVERY
 * property read or method call on a captured `pi` or `ctx` throws the host's
 * stale-ctx guard error. Two rules follow:
 *
 *   1. Code that TRIGGERS a replacement makes the triggering call the last use
 *      of the old ctx. `switchSession`/`newSession`/`fork` take a
 *      `withSession(ctx)` callback that receives the NEW ctx — post-replacement
 *      work goes there. `reload()` has no such seam: post-reload work belongs
 *      in a `session_start` (reason `"reload"`) handler, never after the await.
 *   2. Code that may RECEIVE or RESUME ON a stale ctx — event handlers firing
 *      during teardown (`session_shutdown` et al.), or fire-and-forget work
 *      resuming after an await — probes with `isStaleContextError` and bails
 *      silently: the session the work belonged to no longer exists. Anything
 *      that is not the staleness error must still propagate.
 *
 * Detection is by message — the host exposes no non-throwing staleness probe.
 * If a future Pi rewords the guard this fails OPEN: the error propagates and
 * surfaces as an extension warning again, never silently misbehaving.
 */

/** Substring of Pi's stale-guard message (dist/core/extensions/runner.js `invalidate`). */
const STALE_MARKER = "stale after session replacement";

/** True only for the host guard error thrown on a replaced session's `pi`/`ctx`. */
export function isStaleContextError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(STALE_MARKER);
}
