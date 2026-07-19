/**
 * jardopi-queue/store — the queue's one persisted bit: whether it is armed.
 *
 * The type-while-working queue INTERCEPTS interactive input, so it is opt-in and
 * default-off. That single flag lives at `jardopi/queue/state.json` (L3 global
 * state, never the repo). The in-flight lane contents are session-scoped and stay
 * in memory — a queued thought is not worth persisting across a restart.
 */
import { join } from "node:path";
import { Type } from "typebox";
import { readJsonState, stateDir, writeJsonState } from "../../core/index.ts";

const QUEUE_STATE_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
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
