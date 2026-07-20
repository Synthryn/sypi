/**
 * jardopi-queue/store — the queue's persisted armed flag and its profile default.
 *
 * The type-while-working queue INTERCEPTS interactive input, so it is opt-in and
 * default-off. That single flag lives at `jardopi/queue/state.json` (L3 global
 * state, never the repo). The in-flight lane contents are session-scoped and stay
 * in memory — a queued thought is not worth persisting across a restart.
 *
 * Which lane a bare (unmarked) mid-run line takes is a profile choice, not the
 * queue's own state: it is read off the active profile's `queue.defaultLane`
 * key. Core's `Profile` type does not declare that key, so it is read
 * defensively (the jardopi-verify precedent) — any missing/malformed value
 * falls back to "steer", the historical bare-line behavior (T-242).
 */
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  activeProfile,
  readJsonState,
  readProfile,
  stateDir,
  writeJsonState,
} from "../../core/index.ts";

const QUEUE_STATE_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
});

/** The lane a bare (unmarked) mid-run message routes to. */
export type DefaultLane = "steer" | "followUp";

const QUEUE_PROFILE_SCHEMA = Type.Object({
  defaultLane: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])),
});

/** Path to the armed-flag file; its dir is created on demand. */
export function queueStatePath(): string {
  return join(stateDir("queue"), "state.json");
}

/**
 * Whether the queue is armed to intercept input (default: false). A corrupt
 * flag file reuses the last value read in-process rather than silently
 * disarming (T-202); a genuinely absent file is disarmed.
 */
export function isQueueEnabled(): boolean {
  return readJsonState(queueStatePath(), QUEUE_STATE_SCHEMA, {}).enabled === true;
}

/** Arm or disarm the queue, persisting the choice atomically. */
export function setQueueEnabled(enabled: boolean): void {
  writeJsonState(queueStatePath(), { enabled });
}

/**
 * The default lane for an unmarked mid-run message, read from the active
 * profile's `queue.defaultLane`. A read/parse/shape failure — or an absent key —
 * yields "steer" so a broken profile never silently reroutes captured input.
 */
export function defaultLane(cwd?: string): DefaultLane {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return "steer";
  const raw = (profile as unknown as { queue?: unknown }).queue;
  if (!Check(QUEUE_PROFILE_SCHEMA, raw)) return "steer";
  return (raw as { defaultLane?: DefaultLane }).defaultLane ?? "steer";
}
