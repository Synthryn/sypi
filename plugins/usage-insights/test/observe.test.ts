import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { costOf } from "../src/observe.ts";
import { dayKey, MAX_BYTES, Store } from "../src/store.ts";
import { DAY, DAY_MS, rig } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const make = (...args: Parameters<typeof rig>) => {
  const box = rig(...args);
  boxes.push(box);
  return box;
};
const today = (box: ReturnType<typeof rig>) => {
  const day = box.store.days[dayKey(DAY, false)]?.["sypi"];
  if (day === undefined) throw new Error("no usage recorded for the day");
  return day;
};

it("counts a model request's tokens, cache and provider cost, and times it from the request event", () => {
  const box = make();
  box.event("model.requested", { relatedId: "r1", outcome: "pending" });
  box.advance(1800);
  box.usage({ id: "r1", model: "big", input: 1000, output: 200, cached: 400, costUsd: 0.5 });
  const req = today(box).req["big"];
  expect(req).toMatchObject({
    p: "messages",
    n: 1,
    input: 1000,
    output: 200,
    cacheRead: 400,
    usd: 0.5,
    unpriced: 0,
    ms: 1800,
    timed: 1,
    slowest: 1800,
  });
  expect(today(box).hours[12]).toBe(1);
});

it("prices a call without a reported cost from the settings and counts the rest as unpriced", () => {
  const prices = [{ model: "big-*", input: 10, output: 30, cachedInput: 1 }];
  const box = make({ prices });
  box.usage({ model: "big-1", input: 1_000_000, output: 100_000, cached: 400_000 });
  box.usage({ model: "other", input: 5, output: 5 });
  expect(today(box).req["big-1"]?.usd).toBeCloseTo(6 + 0.4 + 3);
  expect(today(box).req["other"]).toMatchObject({ usd: 0, unpriced: 1 });
  expect(
    costOf(prices, "big-1", {
      modelId: "big-1",
      provider: "x",
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: null,
      cacheWriteTokens: null,
      costUsd: 0.07,
      finishedAtMs: null,
    }),
  ).toBe(0.07);
});

it("counts failed and cancelled requests against the session's last model", () => {
  const box = make();
  box.usage({ model: "big", input: 1 });
  box.event("model.completed", { outcome: "failed" });
  box.event("model.completed", { outcome: "cancelled" });
  box.event("model.completed", { outcome: "completed" });
  expect(today(box).req["big"]).toMatchObject({ n: 1, failed: 1, cancelled: 1 });
});

it("counts tools by kind with duration and outcome, and what edits touched", () => {
  const box = make();
  const done = (name: string, outcome: "completed" | "failed" | "denied", ms: number, lines = 0) =>
    box.event("tool.finished", {
      tool: { name, outcome, durationMs: ms, files: name === "edit" ? 1 : 0, lines },
    });
  done("edit", "completed", 40, 12);
  done("edit", "failed", 10);
  done("command", "completed", 900);
  done("command", "denied", 0);
  expect(today(box).tool["edit"]).toMatchObject({
    n: 2,
    ok: 1,
    failed: 1,
    refused: 0,
    ms: 50,
    slowest: 40,
  });
  expect(today(box).tool["command"]).toMatchObject({ n: 2, ok: 1, refused: 1, ms: 900 });
  expect(today(box)).toMatchObject({ files: 2, lines: 12 });
});

it("times how long people take to answer an approval and records the answer", () => {
  const box = make();
  box.event("approval.waiting", { relatedId: "a1", outcome: "pending" });
  box.advance(4000);
  box.event("approval.resolved", { relatedId: "a1", outcome: "completed" });
  box.event("approval.waiting", { relatedId: "a2", outcome: "pending" });
  box.advance(2000);
  box.event("approval.resolved", { relatedId: "a2", outcome: "cancelled" });
  expect(today(box).approvals).toEqual({
    asked: 2,
    allowed: 1,
    denied: 1,
    waitMs: 6000,
    waited: 2,
    longest: 4000,
  });
});

it("counts turns with their length, compactions, subagent runs and blocked runs", () => {
  const box = make();
  box.event("run.started", { run: "r1", outcome: "pending" });
  box.advance(30_000);
  box.event("run.settled", { run: "r1" });
  box.event("compaction.waiting", { outcome: "pending" });
  box.event("child.finished");
  box.event("child.failed", { outcome: "failed" });
  box.event("run.blocked", { outcome: "pending" });
  expect(today(box)).toMatchObject({
    runs: 1,
    runMs: 30_000,
    compactions: 1,
    children: 2,
    childrenFailed: 1,
    blocked: 1,
  });
});

it("a redelivered event is counted once, and a disabled plugin counts nothing", () => {
  const box = make();
  const event = {
    phase: "compaction.waiting",
    context: { kind: "operation", scope: { sessionId: "s", runId: "r" } },
    eventId: "same",
    revision: "1",
    outcome: "pending",
    relatedId: null,
    subject: { kind: "none" },
  } as never;
  expect(box.recorder.record(event, box.config())).toBe(true);
  expect(box.recorder.record(event, box.config())).toBe(false);
  expect(today(box).compactions).toBe(1);
  box.setConfig({ enabled: false });
  box.event("compaction.waiting");
  expect(today(box).compactions).toBe(1);
});

it("persists across a restart and tracks session length", () => {
  const box = make();
  box.usage({ model: "big", input: 10, session: "s1" });
  box.advance(90_000);
  box.usage({ model: "big", input: 10, session: "s1" });
  const again = new Store(box.data);
  expect(again.days[dayKey(DAY, false)]?.["sypi"]?.req["big"]?.n).toBe(2);
  expect(again.sessions["s1"]).toMatchObject({
    first: DAY,
    last: DAY + 90_000,
    n: 2,
    project: "sypi",
  });
});

it("drops days past the retention setting as new ones arrive", () => {
  const box = make({ retainDays: 7 });
  for (let back = 10; back >= 0; back--) {
    box.usage({ input: 1 });
    box.advance(DAY_MS);
  }
  expect(Object.keys(box.store.days)).toHaveLength(7);
});

it("keeps the file under its size limit by dropping the oldest days", () => {
  const box = make({ retainDays: 730 });
  const wide = Array.from({ length: 30 }, (_, i) => `provider-model-with-a-long-name-${i}`);
  box.store.update(730, () => {
    for (let day = 0; day < 400; day++) {
      const bucket = box.store.bucket(dayKey(DAY + day * DAY_MS, false), "sypi");
      for (const model of wide) {
        const req = box.store.req(bucket, model, "messages");
        req.n = req.input = req.output = 123456;
        req.usd = 1.23456789;
      }
    }
    return true;
  });
  const size = readFileSync(join(box.data, "insights.json"), "utf8").length;
  expect(size).toBeLessThanOrEqual(MAX_BYTES);
  expect(Object.keys(box.store.days).length).toBeLessThan(400);
  expect(Object.keys(box.store.days).length).toBeGreaterThan(30);
});

it("bounds projects, models and tools per day with an other bucket", () => {
  const box = make();
  for (let i = 0; i < 40; i++) {
    box.usage({ model: `m${i}`, input: 1 });
    box.event("tool.finished", {
      tool: { name: `t${i}`, outcome: "completed", durationMs: 1, files: 0, lines: 0 },
    });
  }
  expect(Object.keys(today(box).req)).toHaveLength(33);
  expect(today(box).req["other"]?.n).toBe(8);
  expect(Object.keys(today(box).tool)).toHaveLength(33);
});
