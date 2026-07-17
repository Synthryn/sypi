/**
 * jardopi-queue/store — the queue's one persisted bit: whether it is armed.
 *
 * The type-while-working queue INTERCEPTS interactive input, so it is opt-in and
 * default-off. That single flag lives at `jardopi/queue/state.json` (L3 global
 * state, never the repo). The in-flight lane contents are session-scoped and stay
 * in memory — a queued thought is not worth persisting across a restart.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";

/** Path to the armed-flag file; its dir is created on demand. */
export function queueStatePath(): string {
  return join(stateDir("queue"), "state.json");
}

/** Whether the queue is armed to intercept input (default: false). */
export function isQueueEnabled(): boolean {
  const path = queueStatePath();
  if (!existsSync(path)) return false;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as Record<string, unknown>)["enabled"] === true
    );
  } catch {
    return false;
  }
}

/** Arm or disarm the queue, persisting the choice. */
export function setQueueEnabled(enabled: boolean): void {
  writeFileSync(queueStatePath(), `${JSON.stringify({ enabled })}\n`, "utf8");
}
