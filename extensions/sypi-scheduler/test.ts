/**
 * sypi-scheduler tests — cron/interval/once parsing, the single-runner lock,
 * fire logic (fake timers), the op-dispatch tool, and the command surfaces.
 * All state lands in the harness's temp PI_CODING_AGENT_DIR, never real ~/.pi.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStateCache } from "../../core/state.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { DEFAULT_CADENCE_CRON, UPSTREAM_REVIEW_MARKER } from "../../tooling/upstream/schedule.ts";
import {
  matchesCron,
  nextCronFire,
  nextFire,
  parseCron,
  parseInterval,
  parseOnce,
  ScheduleParseError,
  validateSchedule,
} from "./cron.ts";
import extension, { fireDue, registerScheduler, runTick, TICK_MS } from "./index.ts";
import {
  acquireRunnerLock,
  addSchedule,
  listSchedules,
  LOCK_TTL_MS,
  releaseRunnerLock,
  type Schedule,
  schedulesPath,
} from "./store.ts";

/** A liveness probe that reports every pid alive (the common lock-test case). */
const alive = (): boolean => true;
/** A liveness probe where pid 111 has died. */
const dead111 = (pid: number): boolean => pid !== 111;

/** Build a stored schedule with sane defaults. */
function makeSchedule(over: Partial<Schedule> = {}): Schedule {
  return {
    id: "abc123",
    prompt: "do the thing",
    kind: "interval",
    expr: "1m",
    enabled: true,
    createdAt: "2026-07-22T00:00:00.000Z",
    nextRunAt: 60_000,
    lastRunAt: null,
    runCount: 0,
    ...over,
  };
}

describe("cron parser", () => {
  it("parses wildcards, numbers, lists, ranges, and steps", () => {
    const p = parseCron("*/15 9-17 * * 1-5");
    expect([...p.minute].toSorted((a, b) => a - b)).toEqual([0, 15, 30, 45]);
    expect([...p.hour].toSorted((a, b) => a - b)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(p.dowRestricted).toBe(true);
    expect(p.domRestricted).toBe(false);
  });

  it("maps day-of-week 7 to Sunday (0)", () => {
    expect([...parseCron("0 0 * * 7").dow]).toEqual([0]);
  });

  it("rejects malformed expressions", () => {
    expect(() => parseCron("* * * *")).toThrow(ScheduleParseError); // 4 fields
    expect(() => parseCron("60 * * * *")).toThrow(ScheduleParseError); // minute out of range
    expect(() => parseCron("5-1 * * * *")).toThrow(ScheduleParseError); // descending
    expect(() => parseCron("*/0 * * * *")).toThrow(ScheduleParseError); // zero step
  });

  it("matches a concrete minute and finds the next fire", () => {
    const p = parseCron("30 9 * * *");
    // 2026-07-22 is a Wednesday; 09:30 local.
    const at930 = new Date(2026, 6, 22, 9, 30, 0);
    expect(matchesCron(p, at930)).toBe(true);
    expect(matchesCron(p, new Date(2026, 6, 22, 9, 31, 0))).toBe(false);
    // From 09:00 the next fire is today's 09:30.
    const from = new Date(2026, 6, 22, 9, 0, 0).getTime();
    expect(nextCronFire(p, from)).toBe(at930.getTime());
  });

  it("ORs day-of-month and day-of-week when both are restricted", () => {
    const p = parseCron("0 0 1 * 5"); // 1st of month OR any Friday
    expect(p.domRestricted && p.dowRestricted).toBe(true);
    expect(matchesCron(p, new Date(2026, 6, 1, 0, 0, 0))).toBe(true); // the 1st
    // 2026-07-03 is a Friday.
    expect(matchesCron(p, new Date(2026, 6, 3, 0, 0, 0))).toBe(true);
    expect(matchesCron(p, new Date(2026, 6, 2, 0, 0, 0))).toBe(false); // neither
  });
});

describe("interval and once parsing", () => {
  it("parses interval units into milliseconds", () => {
    expect(parseInterval("45s")).toBe(45_000);
    expect(parseInterval("30m")).toBe(1_800_000);
    expect(parseInterval("2h")).toBe(7_200_000);
    expect(parseInterval("1d")).toBe(86_400_000);
    expect(() => parseInterval("5x")).toThrow(ScheduleParseError);
    expect(() => parseInterval("0m")).toThrow(ScheduleParseError);
  });

  it("computes next fire per kind, and null for a past once", () => {
    expect(nextFire("interval", "10m", 1000)).toBe(1000 + 600_000);
    expect(nextFire("once", "2999-01-01T00:00:00Z", 1000)).toBe(Date.parse("2999-01-01T00:00:00Z"));
    expect(nextFire("once", "2000-01-01T00:00:00Z", Date.now())).toBeNull();
    expect(() => parseOnce("not-a-date")).toThrow(ScheduleParseError);
  });

  it("validateSchedule accepts good and rejects bad strings", () => {
    expect(() => validateSchedule("cron", "0 9 * * 1")).not.toThrow();
    expect(() => validateSchedule("interval", "30m")).not.toThrow();
    expect(() => validateSchedule("cron", "bad")).toThrow(ScheduleParseError);
  });
});

describe("single-runner lock", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
    resetStateCache();
  });
  afterEach(() => {
    void h;
  });

  it("grants the lock to one holder and denies a live rival", () => {
    expect(acquireRunnerLock({ now: () => 1000, pid: 111, isAlive: alive })).toBe(true);
    // A different, live, fresh holder blocks a rival.
    expect(acquireRunnerLock({ now: () => 2000, pid: 222, isAlive: alive })).toBe(false);
    // The holder refreshes its own lock.
    expect(acquireRunnerLock({ now: () => 3000, pid: 111, isAlive: alive })).toBe(true);
  });

  it("takes over a stale lock (heartbeat past TTL) so a crash self-heals", () => {
    expect(acquireRunnerLock({ now: () => 1000, pid: 111, isAlive: () => true })).toBe(true);
    const later = 1000 + LOCK_TTL_MS + 1;
    // 111 still 'alive' but its heartbeat is stale — 222 takes over.
    expect(acquireRunnerLock({ now: () => later, pid: 222, isAlive: () => true })).toBe(true);
  });

  it("takes over a lock held by a dead pid", () => {
    expect(acquireRunnerLock({ now: () => 1000, pid: 111, isAlive: alive })).toBe(true);
    expect(acquireRunnerLock({ now: () => 1500, pid: 333, isAlive: dead111 })).toBe(true);
  });

  it("releases only its own lock", () => {
    expect(acquireRunnerLock({ now: () => 1000, pid: 111, isAlive: () => true })).toBe(true);
    releaseRunnerLock({ pid: 999 }); // not the holder — no-op
    expect(acquireRunnerLock({ now: () => 2000, pid: 222, isAlive: () => true })).toBe(false);
    releaseRunnerLock({ pid: 111 }); // the holder releases
    expect(acquireRunnerLock({ now: () => 3000, pid: 222, isAlive: () => true })).toBe(true);
  });
});

describe("fireDue", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
    resetStateCache();
  });
  afterEach(() => {
    void h;
  });

  it("fires a due schedule, injects the prompt, and reschedules an interval", () => {
    addSchedule(makeSchedule({ id: "s1", kind: "interval", expr: "1m", nextRunAt: 1000 }));
    const sent: string[] = [];
    const fired = fireDue(5000, (p) => sent.push(p));
    expect(fired).toEqual(["s1"]);
    expect(sent).toEqual(["do the thing"]);
    const after = listSchedules().find((s) => s.id === "s1");
    expect(after?.runCount).toBe(1);
    expect(after?.lastRunAt).toBe(5000);
    expect(after?.nextRunAt).toBe(5000 + 60_000); // rescheduled from now, no catch-up storm
    expect(after?.enabled).toBe(true);
  });

  it("disables a 'once' schedule after it fires", () => {
    addSchedule(
      makeSchedule({ id: "o1", kind: "once", expr: "2026-01-01T00:00:00Z", nextRunAt: 500 }),
    );
    const sent: string[] = [];
    fireDue(1000, (p) => sent.push(p));
    const after = listSchedules().find((s) => s.id === "o1");
    expect(after?.enabled).toBe(false);
    expect(after?.nextRunAt).toBeNull();
    expect(after?.runCount).toBe(1);
  });

  it("does not fire a disabled or not-yet-due schedule", () => {
    addSchedule(makeSchedule({ id: "d1", enabled: false, nextRunAt: 100 }));
    addSchedule(makeSchedule({ id: "f1", nextRunAt: 999_999 }));
    const sent: string[] = [];
    expect(fireDue(1000, (p) => sent.push(p))).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("runner tick + fake timers", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
    resetStateCache();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires due schedules on the interval when it holds the lock", async () => {
    const base = new Date(2026, 6, 22, 9, 0, 0).getTime();
    vi.setSystemTime(base);
    // Register with an injected lock identity so the tick is deterministic.
    await h.load((pi) =>
      registerScheduler(pi, { now: () => Date.now(), pid: 4242, isAlive: () => true }),
    );
    // Add a schedule due one minute out.
    await h.callTool("schedule", { op: "add", kind: "interval", expr: "1m", prompt: "ping" });
    await h.emit("session_start", { type: "session_start" });
    expect(h.sentMessages.length).toBe(0); // nothing due yet

    // Advance past the due time and let the interval tick.
    vi.setSystemTime(base + 61_000);
    await vi.advanceTimersByTimeAsync(TICK_MS * 3);
    expect(h.sentMessages.map((m) => (m as { content?: unknown }).content)).toContain("ping");
  });

  it("does not fire when another live session holds the lock", async () => {
    const base = Date.now();
    // Pre-seed the lock as held by a live foreign pid.
    acquireRunnerLock({ now: () => base, pid: 5000, isAlive: () => true });
    resetStateCache();
    addSchedule(makeSchedule({ id: "x", nextRunAt: base - 1000 }));
    const sent: string[] = [];
    runTick({ now: () => base, pid: 6000, isAlive: () => true, send: (p) => sent.push(p) });
    expect(sent).toEqual([]);
  });
});

describe("schedule tool", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    resetStateCache();
    await h.load(extension);
  });

  it("adds a schedule and persists it", async () => {
    const res = await h.callTool("schedule", {
      op: "add",
      kind: "cron",
      expr: "0 9 * * 1",
      prompt: "weekly review",
    });
    expect(res.isError).toBeUndefined();
    const stored = JSON.parse(readFileSync(schedulesPath(), "utf8")) as { schedules: Schedule[] };
    expect(stored.schedules.length).toBe(1);
    expect(stored.schedules[0]?.prompt).toBe("weekly review");
    expect(stored.schedules[0]?.nextRunAt).not.toBeNull();
  });

  it("rejects a malformed schedule and a past 'once'", async () => {
    const bad = await h.callTool("schedule", {
      op: "add",
      kind: "cron",
      expr: "nope",
      prompt: "x",
    });
    expect(bad.isError).toBe(true);
    const past = await h.callTool("schedule", {
      op: "add",
      kind: "once",
      expr: "2000-01-01T00:00:00Z",
      prompt: "x",
    });
    expect(past.isError).toBe(true);
    expect(listSchedules().length).toBe(0);
  });

  it("lists, removes, and run-now injects the prompt", async () => {
    await h.callTool("schedule", { op: "add", kind: "interval", expr: "2h", prompt: "hydrate" });
    const id = listSchedules()[0]?.id ?? "";
    const listed = await h.callTool("schedule", { op: "list" });
    expect(listed.content[0]?.text).toContain("hydrate");

    const ran = await h.callTool("schedule", { op: "run-now", id });
    expect(ran.isError).toBeUndefined();
    expect(h.sentMessages.map((m) => (m as { content?: unknown }).content)).toContain("hydrate");
    expect(listSchedules()[0]?.runCount).toBe(1);

    const removed = await h.callTool("schedule", { op: "remove", id });
    expect(removed.isError).toBeUndefined();
    expect(listSchedules().length).toBe(0);

    const missing = await h.callTool("schedule", { op: "remove", id: "nope" });
    expect(missing.isError).toBe(true);
  });
});

describe("upstream review seeding", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    resetStateCache();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 22, 9, 0, 0));
    await h.load(extension);
  });
  afterEach(async () => {
    await h.emit("session_shutdown", { type: "session_shutdown" });
    vi.useRealTimers();
  });

  /** Make the harness cwd look like this fork's checkout. */
  function fakeCheckout(): void {
    mkdirSync(join(h.cwd, "tooling", "upstream"), { recursive: true });
    writeFileSync(join(h.cwd, "tooling", "upstream", "cli.ts"), "");
  }

  it("seeds the weekly review in the checkout, only when absent", async () => {
    fakeCheckout();
    await h.emit("session_start", { type: "session_start" });
    const seeded = listSchedules();
    expect(seeded.length).toBe(1);
    expect(seeded[0]?.kind).toBe("cron");
    expect(seeded[0]?.expr).toBe(DEFAULT_CADENCE_CRON);
    expect(seeded[0]?.prompt.startsWith(UPSTREAM_REVIEW_MARKER)).toBe(true);
    expect(seeded[0]?.nextRunAt).not.toBeNull();

    await h.emit("session_start", { type: "session_start" });
    expect(listSchedules().length).toBe(1); // idempotent — the seed writes once
  });

  it("warns that the review is overdue when it has never run", async () => {
    fakeCheckout();
    await h.emit("session_start", { type: "session_start" });
    const overdue = h.notifications.filter((n) => n.message.includes("upstream review overdue"));
    expect(overdue.length).toBe(1);
    expect(overdue[0]?.level).toBe("warning");
  });

  it("does nothing outside the checkout", async () => {
    await h.emit("session_start", { type: "session_start" });
    expect(listSchedules().length).toBe(0);
    expect(h.notifications.some((n) => n.message.includes("upstream review"))).toBe(false);
  });
});

describe("schedule command", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    resetStateCache();
    await h.load(extension);
  });

  it("prints the text listing headlessly", async () => {
    await h.callTool("schedule", { op: "add", kind: "interval", expr: "1h", prompt: "stretch" });
    h.hasUI = false;
    await h.runCommand("schedule", "");
    expect(h.notifications.at(-1)?.message).toContain("stretch");
  });

  it("notes the empty state", async () => {
    h.hasUI = false;
    await h.runCommand("schedule", "list");
    expect(h.notifications.at(-1)?.message).toContain("no schedules");
  });
});
