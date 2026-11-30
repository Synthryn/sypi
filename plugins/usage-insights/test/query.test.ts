import { afterEach, expect, it } from "vitest";
import { dayKey } from "../src/store.ts";
import { daysBack, summarize, type Filter } from "../src/query.ts";
import { DAY, DAY_MS, rig } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const make = () => {
  const box = rig();
  boxes.push(box);
  return box;
};
const all: Filter = { span: "all", model: "", project: "" };

/** Uses on the given days back from DAY (0 = today). */
function history(box: ReturnType<typeof rig>, daysAgo: readonly number[]) {
  for (const back of [...daysAgo].toSorted((a, b) => b - a)) {
    const to = DAY - back * DAY_MS;
    box.advance(to - box.at());
    box.usage({
      model: back % 2 === 0 ? "even" : "odd",
      input: 100 + back,
      output: 10,
      costUsd: 1,
    });
  }
  box.advance(DAY - box.at());
}

it("daysBack lists whole calendar days oldest first", () => {
  expect(daysBack(DAY, 3, false)).toEqual(["2026-11-26", "2026-11-27", "2026-11-28"]);
  expect(daysBack(DAY, 2, true)).toHaveLength(2);
});

it("day, week and month cover today, seven and thirty days; all covers everything kept", () => {
  const box = make();
  history(box, [0, 3, 10, 45]);
  const count = (span: Filter["span"]) =>
    summarize(box.store, { ...all, span }, DAY, false).total.n;
  expect(count("day")).toBe(1);
  expect(count("week")).toBe(2);
  expect(count("month")).toBe(3);
  expect(count("all")).toBe(4);
});

it("filters by model and project and lists what exists for the choices", () => {
  const box = make();
  history(box, [0, 1, 2]);
  const s = summarize(box.store, { span: "week", model: "even", project: "" }, DAY, false);
  expect(s.total.n).toBe(2);
  expect(s.knownModels).toEqual(["even", "odd"]);
  expect(s.knownProjects).toEqual(["sypi"]);
  expect(
    summarize(box.store, { span: "week", model: "", project: "nope" }, DAY, false).total.n,
  ).toBe(0);
});

it("the day chart covers at least a week with a point per day", () => {
  const box = make();
  history(box, [0, 2]);
  const s = summarize(box.store, { ...all, span: "day" }, DAY, false);
  expect(s.days).toHaveLength(7);
  expect(s.days.at(-1)).toMatchObject({ day: dayKey(DAY, false), requests: 1, usd: 1 });
  expect(s.days.find((d) => d.day === dayKey(DAY - 2 * DAY_MS, false))?.requests).toBe(1);
});

it("ranks models by tokens and sums tools", () => {
  const box = make();
  box.usage({ model: "small", input: 10 });
  box.usage({ model: "big", input: 1000 });
  box.event("tool.finished", {
    tool: { name: "a", outcome: "completed", durationMs: 5, files: 0, lines: 0 },
  });
  box.event("tool.finished", {
    tool: { name: "b", outcome: "failed", durationMs: 50, files: 0, lines: 0 },
  });
  const s = summarize(box.store, { ...all, span: "day" }, DAY, false);
  expect(s.models.map(([name]) => name)).toEqual(["big", "small"]);
  expect(s.tools.map(([name]) => name)).toEqual(["b", "a"]);
  expect(s.toolTotal).toMatchObject({ n: 2, ok: 1, failed: 1, ms: 55, slowest: 50 });
});

it("streaks count consecutive days ending today or yesterday, and the longest run", () => {
  const box = make();
  history(box, [1, 2, 3, 6, 7]);
  const s = summarize(box.store, all, DAY, false);
  expect(s.streak).toEqual({ current: 3, longest: 3, activeDays: 5 });
  history(box, [0]);
  expect(summarize(box.store, all, DAY, false).streak.current).toBe(4);
});

it("session length averages first to last activity of sessions in range", () => {
  const box = make();
  box.usage({ session: "a" });
  box.advance(60_000);
  box.usage({ session: "a" });
  box.usage({ session: "b" });
  const s = summarize(box.store, { ...all, span: "day" }, DAY + 60_000, false);
  expect(s.sessions).toEqual({ n: 2, averageMs: 30_000, longestMs: 60_000 });
});
