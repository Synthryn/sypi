/**
 * sypi-scheduler/store: schedule persistence and the single-runner lock.
 *
 * All state is global under `~/.sypi/scheduler/`: schedules in
 * `schedules.json`, the runner lock in `runner.lock`, both through the public
 * crash-safe atomic state helpers. The lock record carries
 * the holder's pid and a heartbeat; a candidate takes over when it's empty,
 * its own, held by a dead PID, or stale. A crashed runner can then self-heal.
 */
import { join } from "node:path";
import {
  extensionStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import { Type } from "typebox";
import { Check } from "typebox/value";
export const ScheduleSchema = Type.Object({
  id: Type.String(),
  prompt: Type.String(),
  kind: Type.Union([Type.Literal("cron"), Type.Literal("interval"), Type.Literal("once")]),
  expr: Type.String(),
  enabled: Type.Boolean(),
  createdAt: Type.String(),
  /** Next fire (epoch ms), or null when finished/unschedulable. */
  nextRunAt: Type.Union([Type.Number(), Type.Null()]),
  /** Last fire (epoch ms), or null when never run. */
  lastRunAt: Type.Union([Type.Number(), Type.Null()]),
  runCount: Type.Number(),
});
const StoreSchema = Type.Object({
  schedules: Type.Array(ScheduleSchema),
});
const EMPTY_STORE = { schedules: [] };
const LockSchema = Type.Object({
  pid: Type.Number(),
  heartbeat: Type.Number(),
});
const EMPTY_LOCK = { pid: 0, heartbeat: 0 };
/**
 * How long the runner lock stays valid without a heartbeat. Three tick periods:
 * a live holder refreshes every tick, so a lock this stale means its holder
 * crashed and any session may take over.
 */
export const LOCK_TTL_MS = 90_000;
export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
export function schedulesPath() {
  return join(extensionStateDir("scheduler"), "schedules.json");
}
export function lockPath() {
  return join(extensionStateDir("scheduler"), "runner.lock");
}
function readState(path, valid, fallback, onCorrupt) {
  try {
    const value = readAtomicStateObject(path);
    if (value === undefined) return fallback;
    if (valid(value)) return value;
    onCorrupt?.(`scheduler: invalid state file ${path}`);
  } catch (error) {
    onCorrupt?.(error instanceof Error ? error.message : String(error));
  }
  return fallback;
}
function isStore(value) {
  return Check(StoreSchema, value);
}
function isLock(value) {
  return Check(LockSchema, value);
}
/** Every stored schedule (a corrupt file surfaces the notice, keeps last-good). */
export function listSchedules(onCorrupt) {
  return readState(schedulesPath(), isStore, EMPTY_STORE, onCorrupt).schedules;
}
export function addSchedule(schedule) {
  updateAtomicStateObject(schedulesPath(), (current) => ({
    schedules: [...(current !== undefined && isStore(current) ? current.schedules : []), schedule],
  }));
}
export function removeSchedule(id) {
  let removed = false;
  updateAtomicStateObject(schedulesPath(), (current) => {
    const cur = current !== undefined && isStore(current) ? current : EMPTY_STORE;
    const next = cur.schedules.filter((s) => s.id !== id);
    removed = next.length !== cur.schedules.length;
    return { schedules: next };
  });
  return removed;
}
/**
 * Replace stored schedules whose id appears in `updates` with the new record,
 * atomically (used by the runner after firing recomputes nextRunAt). Unknown
 * ids are ignored — a schedule removed mid-tick is not resurrected.
 */
export function persistUpdates(updates) {
  if (updates.length === 0) return;
  const byId = new Map(updates.map((u) => [u.id, u]));
  updateAtomicStateObject(schedulesPath(), (current) => ({
    schedules: (current !== undefined && isStore(current) ? current.schedules : []).map(
      (s) => byId.get(s.id) ?? s,
    ),
  }));
}
/**
 * Acquire or refresh the runner lock. Returns true when this process now
 * holds it. Takeover is allowed when empty, already ours, held by a dead
 * pid, or stale ({@link LOCK_TTL_MS}); otherwise the live holder wins.
 */
export function acquireRunnerLock(deps) {
  let held = false;
  updateAtomicStateObject(lockPath(), (current) => {
    const cur = current !== undefined && isLock(current) ? current : EMPTY_LOCK;
    const stale =
      cur.pid === 0 ||
      cur.pid === deps.pid ||
      !deps.isAlive(cur.pid) ||
      deps.now() - cur.heartbeat > LOCK_TTL_MS;
    if (stale) {
      held = true;
      return { pid: deps.pid, heartbeat: deps.now() };
    }
    held = false;
    return cur;
  });
  return held;
}
export function releaseRunnerLock(deps) {
  updateAtomicStateObject(lockPath(), (current) => {
    const cur = current !== undefined && isLock(current) ? current : EMPTY_LOCK;
    return cur.pid === deps.pid ? EMPTY_LOCK : cur;
  });
}
