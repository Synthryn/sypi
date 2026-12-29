import { graphemes } from "../../../../../apps/sypi/src/text/graphemes.ts";
import { afterEach, describe, expect, it } from "vitest";
import { pageActionId } from "../../../../../apps/sypi/src/client-extensions/pages.ts";
import { statsModuleWith } from "../../../../../apps/sypi/src/client-modules/stats/index.tsx";
import {
  RollupStore,
  type CallRecord,
} from "../../../../../apps/sypi/src/features/ledger/rollups.ts";
import { moduleFeature } from "../../client-extensions/testing.ts";
import { mountFeature } from "../../features/testing.tsx";
import { mountShell } from "../../shell/testing.tsx";
import { memoryStorage } from "./harness.ts";

const STATS_OPEN = pageActionId("fixture", "stats");
const NOW = Date.UTC(2026, 10, 20, 12);

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const call = (over: Partial<CallRecord> & Pick<CallRecord, "key">): CallRecord => ({
  day: "2026-11-20",
  finishedAt: NOW - 60_000,
  model: "big-model",
  provider: "responses",
  outcome: "completed",
  durationMs: 3000,
  ttftMs: 800,
  genMs: 2000,
  input: 1000,
  output: 100,
  cached: 400,
  cost: 0.5,
  saved: 0.25,
  ...over,
});

/** `Default` is the profile the test app runs under; `Other` is another one sharing the file. */
function seeded(): RollupStore {
  const store = RollupStore.open(":memory:");
  store.record("Default", call({ key: "a" }), 200);
  store.record("Default", call({ key: "b", ttftMs: 1200, outcome: "failed", output: 0 }), 200);
  store.record("Default", call({ key: "c", model: "bare", saved: null, cached: 0 }), 200);
  store.record("Other", call({ key: "a", model: "secret-model", outcome: "failed" }), 200);
  return store;
}

const statsFeature = (store: RollupStore | null) =>
  moduleFeature(
    statsModuleWith({
      storage: () => memoryStorage(),
      now: () => NOW,
      rollups: () => {
        if (store === null) throw new Error("disk is read-only");
        return store;
      },
    }),
    {
      control: {},
      surfaces: {
        version: 1,
        module: "usage-stats",
        pages: [{ id: "stats", title: "Stats", slash: ["stats"] }],
        terminals: [],
      },
    },
  );

async function mountTabs(columns: number, store: RollupStore | null = seeded()) {
  const m = await mountFeature(statsFeature(store), ["transcript", "composer"], {
    columns,
    rows: 60,
    settings: { stats: { dayBoundary: "utc", chartHeight: 2 } },
    before: ({ slots }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      slots.declare("composer", () => <span>COMPOSER</span>);
    },
  });
  unmounts.push(() => m.view.unmount());
  await m.actions.run(STATS_OPEN);
  await m.settle();
  const next = async (times = 1): Promise<string> => {
    for (let n = 0; n < times; n++) {
      await m.view.user.keyboard("t");
      await m.settle();
    }
    return m.view.frame();
  };
  return { ...m, next };
}

const fits = (frame: string, columns: number): void => {
  for (const text of frame.split("\n"))
    expect(graphemes(text.trimEnd()).length).toBeLessThanOrEqual(columns);
};

describe("stats tabs", () => {
  it("cycles tabs with the key, and shows only the open profile's rows", async () => {
    const m = await mountTabs(120);
    expect(m.view.frame()).toContain("Requests");
    const speed = await m.next();
    expect(speed).toContain("Time to first token");
    expect(speed).toContain("big-model");
    expect(speed).toContain("All models");
    const cache = await m.next();
    expect(cache).toContain("Cache savings by model");
    expect(cache).toContain("big-model");
    const errors = await m.next();
    expect(errors).toContain("Errors by kind");
    expect(errors).toContain("failed");
    // The other profile's failure on its own model never shows here.
    for (const frame of [speed, cache, errors]) expect(frame).not.toContain("secret-model");
    const traces = await m.next();
    expect(traces).toContain("Recent requests");
    expect(traces).not.toContain("secret-model");
    expect(await m.next()).toContain("Requests");
  });

  it("states cache savings where a model is priced and n/a where it is not", async () => {
    const m = await mountTabs(120);
    const frame = await m.next(2);
    const big = frame.split("\n").find((text) => text.includes("big-model")) ?? "";
    expect(big).toContain("$0.50");
    const bare = frame.split("\n").find((text) => text.includes("bare")) ?? "";
    expect(bare).toContain("n/a");
  });

  it("fits a phone on every tab with the narrow columns, and shows more columns wide", async () => {
    const narrow = await mountTabs(40);
    for (const times of [1, 1, 1, 1]) {
      const frame = await narrow.next(times);
      fits(frame, 40);
    }
    const wide = await mountTabs(140);
    const traces = await wide.next(4);
    expect(traces).toContain("TTFT");
    expect(traces).toContain("Out");
    const phone = await mountTabs(40);
    expect(await phone.next(4)).not.toContain("TTFT");
    const wideSpeed = await mountTabs(140);
    expect(await wideSpeed.next()).toMatch(/\bn\b/u);
    const phoneSpeed = await mountTabs(40);
    expect(await phoneSpeed.next()).not.toMatch(/\bn\b/u);
  });

  it("keeps every tab label, heading and value whole at 40 columns, as it does wide", async () => {
    const labels = ["Overview", "Speed", "Cache", "Errors", "Traces"];
    const pages = [
      ["Requests", ["Overview"]],
      ["Time to first token", ["Output tokens per second", "big-model", "800ms"]],
      ["Cache savings by model", ["big-model", "$0.50", "n/a"]],
      ["Errors by kind", ["Latest failed requests", "big-model", "failed"]],
      ["Recent requests", ["big-model", "completed", "3.0s"]],
    ] as const;
    for (const columns of [40, 120]) {
      const m = await mountTabs(columns);
      for (const [n, [heading, texts]] of pages.entries()) {
        const frame = n === 0 ? m.view.frame() : await m.next();
        fits(frame, columns);
        for (const label of labels) expect(frame).toContain(label);
        expect(frame).toContain(heading);
        expect(texts.length).toBeGreaterThan(0);
        for (const text of texts) expect(frame).toContain(text);
      }
    }
  });

  it("sizes a table to its pane, not the window, beside the sidebar", async () => {
    const m = await mountShell(
      [statsFeature(seeded())],
      { stats: { dayBoundary: "utc", chartHeight: 2 } },
      { columns: 160, rows: 48 },
    );
    unmounts.push(m.stop);
    await m.actions.run(STATS_OPEN);
    await m.settle();
    await m.view.user.keyboard("t");
    await m.settle();
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("LEFTBAR");
    const heading = frame.split("\n").find((text) => text.includes("Model")) ?? "";
    expect(heading).toContain("p90");
  });

  it("opens a request's details on Enter and moves between rows with the arrows", async () => {
    const m = await mountTabs(120);
    expect(await m.next(4)).not.toContain("Request details");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Request details");
    expect(m.view.frame()).toContain("first");
    await m.view.user.keyboard("{ArrowDown}");
    await m.settle();
    await m.view.user.keyboard("{ArrowDown}");
    await m.settle();
    expect(m.view.frame()).toContain("Request details");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).not.toContain("Request details");
  });

  it("says so when a profile has no records, and why when the store cannot open", async () => {
    const empty = await mountTabs(120, RollupStore.open(":memory:"));
    expect(await empty.next()).toContain("No timed requests");
    expect(await empty.next(3)).toContain("No requests recorded yet");
    const broken = await mountTabs(120, null);
    expect(await broken.next()).toContain("Could not be stored: disk is read-only");
  });
});
