/**
 * jardopi-queue/store — the queue's profile-backed settings and the legacy
 * armed-flag migration.
 *
 * The type-while-working queue INTERCEPTS interactive input, so it is opt-in and
 * default-off. Since T-303 the armed flag is a per-profile setting
 * (`queue.enabled`), toggled by `/q on|off` — no separate state file. The
 * in-flight lane contents are session-scoped and stay in memory — a queued
 * thought is not worth persisting across a restart.
 *
 * Migration: before T-303 the flag was persisted at `jardopi/queue/state.json`.
 * That file is now migration-read only — honored while the profile has no
 * `queue.enabled` of its own, and folded into the profile once on
 * `session_start` (never-clobber: a hand-set profile value always wins), after
 * which it is retired and the profile is the single source of truth.
 *
 * All profile keys (`queue.enabled` / `queue.defaultLane` / `queue.watchdogMs`)
 * are read defensively PER KEY (the jardopi-verify precedent): one mistyped
 * value falls back to that key's default without invalidating the others.
 */
import { join } from "node:path";
import { Type } from "typebox";
import {
  activeProfile,
  readJsonState,
  readProfile,
  stateDir,
  writeJsonState,
  writeProfile,
} from "../../core/index.ts";

/** The pre-T-303 persisted armed flag (migration-read only). */
const LEGACY_STATE_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
});

/** The lane a bare (unmarked) mid-run message routes to. */
export type DefaultLane = "steer" | "followUp";

/**
 * Default watchdog delay before captured input is force-flushed without a
 * streaming boundary event (2 minutes — long enough for any real tool boundary
 * to arrive first, short enough that a wedged stream never strands a thought).
 * Tunable per profile via `queue.watchdogMs` (L10: nothing hardcoded shut).
 */
export const DEFAULT_WATCHDOG_MS = 120_000;

/** Path to the legacy armed-flag file (migration-read only since T-303). */
export function queueStatePath(): string {
  return join(stateDir("queue"), "state.json");
}

/** The active profile's raw `queue` block, when it is an object at all. */
function queueBlock(cwd?: string): Record<string, unknown> | undefined {
  const raw: unknown = readProfile(activeProfile(cwd))?.queue;
  if (typeof raw !== "object" || raw === null) return undefined;
  return raw as Record<string, unknown>;
}

/**
 * Whether the queue is armed to intercept input (default: false). The active
 * profile's `queue.enabled` wins; while it is unset, a legacy pre-T-303
 * `state.json` flag is still honored (until `migrateLegacyState` retires it).
 */
export function isQueueEnabled(cwd?: string): boolean {
  const fromProfile = queueBlock(cwd)?.["enabled"];
  if (typeof fromProfile === "boolean") return fromProfile;
  return readJsonState(queueStatePath(), LEGACY_STATE_SCHEMA, {}).enabled === true;
}

/**
 * Arm or disarm the queue by writing `queue.enabled` on the active profile
 * (creating a minimal profile file when none exists yet). Every other profile
 * field — including the rest of the `queue` block — is preserved.
 */
export function setQueueEnabled(enabled: boolean, cwd?: string): void {
  const name = activeProfile(cwd);
  const profile = readProfile(name) ?? { name };
  writeProfile({ ...profile, queue: { ...profile.queue, enabled } });
}

/**
 * Fold the pre-T-303 legacy armed flag into the active profile, once.
 * Never-clobber discipline: the flag is copied only when the profile has no
 * `queue.enabled` of its own (a hand-set value always wins); either way the
 * legacy file is then emptied so the profile is the single source of truth. A
 * missing/invalid profile file leaves the legacy flag in place (it is still
 * honored by `isQueueEnabled`) and the migration retries next session.
 */
export function migrateLegacyState(cwd?: string): void {
  const legacy = readJsonState(queueStatePath(), LEGACY_STATE_SCHEMA, undefined);
  if (legacy?.enabled === undefined) return; // nothing persisted — nothing to do
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return;
  if (profile.queue?.enabled === undefined) {
    writeProfile({ ...profile, queue: { ...profile.queue, enabled: legacy.enabled } });
  }
  writeJsonState(queueStatePath(), {}); // honored once — retired
}

/**
 * The default lane for an unmarked mid-run message, read from the active
 * profile's `queue.defaultLane`. A read/parse failure — or an absent/invalid
 * value — yields "steer" so a broken profile never silently reroutes captured
 * input.
 */
export function defaultLane(cwd?: string): DefaultLane {
  const raw = queueBlock(cwd)?.["defaultLane"];
  return raw === "followUp" ? "followUp" : "steer";
}

/**
 * How long captured input may wait for a streaming boundary event before the
 * watchdog force-flushes it, from the active profile's `queue.watchdogMs`. An
 * absent or invalid value takes {@link DEFAULT_WATCHDOG_MS}.
 */
export function watchdogMs(cwd?: string): number {
  const raw = queueBlock(cwd)?.["watchdogMs"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_WATCHDOG_MS;
}
