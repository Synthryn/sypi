/**
 * sypi-queue/store — profile-backed queue settings.
 *
 * The queue is armed by default, so typing while the agent works needs no
 * command; `queue.enabled: false` disarms it. Profile keys are read per-key,
 * so one mistyped value does not invalidate the others. Lane contents are
 * session-scoped and never persisted.
 */
import { join } from "node:path";
import { Type } from "typebox";
import { activeProfile, readProfile, writeProfile } from "../../core/profile.ts";
import { readJsonState, writeJsonState } from "../../core/state.ts";
import { stateDir } from "../../core/paths.ts";

/** The legacy persisted armed flag (migration-read only). */
const LEGACY_STATE_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
});

/** The lane a bare (unmarked) mid-run message routes to. */
export type DefaultLane = "steer" | "followUp";

/**
 * Force-flush delay when no streaming boundary event arrives: long enough for
 * a real tool boundary to land first, short enough that a wedged stream never
 * strands a thought.
 */
export const DEFAULT_WATCHDOG_MS = 120_000;

export function queueStatePath(): string {
  return join(stateDir("queue"), "state.json");
}

function queueBlock(cwd?: string): Record<string, unknown> | undefined {
  const raw: unknown = readProfile(activeProfile(cwd))?.queue;
  if (typeof raw !== "object" || raw === null) return undefined;
  return raw as Record<string, unknown>;
}

/**
 * Armed state, default true — capture is the automatic behavior and disarming
 * is the explicit choice. The profile wins; the legacy `state.json` flag is
 * the fallback while it survives, so a persisted `false` still disarms.
 */
export function isQueueEnabled(cwd?: string): boolean {
  const fromProfile = queueBlock(cwd)?.["enabled"];
  if (typeof fromProfile === "boolean") return fromProfile;
  return readJsonState(queueStatePath(), LEGACY_STATE_SCHEMA, {}).enabled ?? true;
}

/** Arms or disarms the queue, preserving every other profile field. */
export function setQueueEnabled(enabled: boolean, cwd?: string): void {
  const name = activeProfile(cwd);
  const profile = readProfile(name) ?? { name };
  writeProfile({ ...profile, queue: { ...profile.queue, enabled } });
}

/**
 * Fold the legacy armed flag into the active profile, once. Copied only
 * when the profile has no `queue.enabled` of its own (never clobber a
 * hand-set value); a missing/invalid profile retries the migration next session.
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
 * The default lane for an unmarked mid-run message. A read/parse failure
 * or invalid value yields "steer" so a broken profile never silently
 * reroutes captured input.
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
