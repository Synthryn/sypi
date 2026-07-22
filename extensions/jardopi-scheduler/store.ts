/**
 * jardopi-scheduler/store — schedule persistence and the single-runner lock.
 *
 * All state is global (a schedule fires into whichever live pi session holds the
 * runner lock, not a project) and lives under `~/.pi/agent/jardopi/scheduler/`
 * (L3): the schedule list in `schedules.json`, the runner lock in `runner.lock`.
 * Reads/writes go through core's crash-safe `readJsonState`/`updateJsonState`
 * (atomic temp+rename under an fs lock), so concurrent sessions editing the same
 * file never lose an update or read a torn file.
 *
 * Single-runner lock: only ONE pi instance fires schedules at a time. The lock
 * record carries the holder's pid and a heartbeat epoch; a candidate takes over
 * when the record is empty, its own, held by a dead pid, or its heartbeat is
 * older than {@link LOCK_TTL_MS} — so a crashed runner self-heals on the next
 * tick of any live session. `isAlive`/`pid`/`now` are injected for tests.
 */
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { readJsonState, stateDir, updateJsonState } from "../../core/index.ts";

/** A single stored schedule. */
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

export type Schedule = Static<typeof ScheduleSchema>;

const StoreSchema = Type.Object({
  schedules: Type.Array(ScheduleSchema),
});

type Store = Static<typeof StoreSchema>;

const EMPTY_STORE: Store = { schedules: [] };

const LockSchema = Type.Object({
  pid: Type.Number(),
  heartbeat: Type.Number(),
});

type Lock = Static<typeof LockSchema>;

const EMPTY_LOCK: Lock = { pid: 0, heartbeat: 0 };

/**
 * How long the runner lock stays valid without a heartbeat. Three tick periods:
 * a live holder refreshes every tick, so a lock this stale means its holder
 * crashed and any session may take over.
 */
export const LOCK_TTL_MS = 90_000;

/** Injected clock/process seams so the lock tests without real timers or pids. */
export interface LockDeps {
  now: () => number;
  pid: number;
  isAlive: (pid: number) => boolean;
}

/** Whether an OS process is alive; the live default for {@link LockDeps.isAlive}. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Path to the schedule list file. */
export function schedulesPath(): string {
  return join(stateDir("scheduler"), "schedules.json");
}

/** Path to the runner lock file. */
export function lockPath(): string {
  return join(stateDir("scheduler"), "runner.lock");
}

/** Every stored schedule (a corrupt file surfaces the notice, keeps last-good). */
export function listSchedules(onCorrupt?: (message: string) => void): Schedule[] {
  return readJsonState(schedulesPath(), StoreSchema, EMPTY_STORE, {
    label: "scheduler/schedules.json",
    ...(onCorrupt ? { onCorrupt } : {}),
  }).schedules;
}

/** Append a schedule (already fully formed by the caller). */
export function addSchedule(schedule: Schedule): void {
  updateJsonState(schedulesPath(), StoreSchema, EMPTY_STORE, (cur) => ({
    schedules: [...cur.schedules, schedule],
  }));
}

/** Remove a schedule by id; returns whether one was removed. */
export function removeSchedule(id: string): boolean {
  let removed = false;
  updateJsonState(schedulesPath(), StoreSchema, EMPTY_STORE, (cur) => {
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
export function persistUpdates(updates: readonly Schedule[]): void {
  if (updates.length === 0) return;
  const byId = new Map(updates.map((u) => [u.id, u]));
  updateJsonState(schedulesPath(), StoreSchema, EMPTY_STORE, (cur) => ({
    schedules: cur.schedules.map((s) => byId.get(s.id) ?? s),
  }));
}

/**
 * Acquire or refresh the runner lock. Returns true when THIS process now holds
 * it. Takeover is allowed when the lock is empty, already ours, held by a dead
 * pid, or its heartbeat has gone stale ({@link LOCK_TTL_MS}); otherwise we leave
 * the live holder's record untouched and return false.
 */
export function acquireRunnerLock(deps: LockDeps): boolean {
  let held = false;
  updateJsonState(lockPath(), LockSchema, EMPTY_LOCK, (cur) => {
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

/** Release the runner lock if we hold it (best-effort, on shutdown). */
export function releaseRunnerLock(deps: Pick<LockDeps, "pid">): void {
  updateJsonState(lockPath(), LockSchema, EMPTY_LOCK, (cur) =>
    cur.pid === deps.pid ? EMPTY_LOCK : cur,
  );
}
