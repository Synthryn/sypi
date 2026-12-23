import { graphemes } from "../../../../../apps/sypi/src/text/graphemes.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { mountFeature } from "../../features/testing.tsx";
import { FakeSource, callOf, memoryStorage, session } from "./harness.ts";
import { moduleFeature } from "../../client-extensions/testing.ts";
import { pageActionId } from "../../../../../apps/sypi/src/client-extensions/pages.ts";
import { statsModuleWith } from "../../../../../apps/sypi/src/client-modules/stats/index.tsx";
import {
  addMessage,
  addRequest,
  addTool,
  emptyLedger,
  type RequestRow,
} from "../../../../../apps/sypi/src/features/ledger/ledger.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const STATS_OPEN = pageActionId("fixture", "stats");
const NOW = Date.UTC(2026, 10, 20, 12);
/** A short plot and a 160-cell screen keep both tables, side by side, on the 24-row test screen. */
const UTC = { stats: { dayBoundary: "utc", chartHeight: 2 } };

const at = (seq: number) => ({ sessionId: "a", seq });

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  provider: "responses",
  model: "big",
  input: 1000,
  output: 100,
  cached: 500,
  cost: 1.25,
  ...over,
});

/** A ledger with one request today, one three weeks ago and one two months ago. */
function seeded(): string {
  const ledger = emptyLedger();
  addRequest(ledger, "2026-11-20", "s1", row());
  addRequest(
    ledger,
    "2026-10-30",
    "s2",
    row({ model: "small", input: 2000, output: 0, cached: 0, cost: null }),
  );
  addRequest(ledger, "2026-09-25", "s3", row({ input: 4000, output: 0 }));
  addTool(ledger, "2026-11-20", "s1", "bash", false);
  addTool(ledger, "2026-10-30", "s2", "bash", true);
  addMessage(ledger, "2026-11-20", "s1");
  return JSON.stringify(ledger);
}

async function mountStats(
  control: Partial<RuntimeControl>,
  storage = memoryStorage(seeded()),
  settings: Record<string, Record<string, unknown>> = UTC,
  columns = 160,
) {
  const m = await mountFeature(
    moduleFeature(statsModuleWith({ storage: () => storage, now: () => NOW }), {
      control,
      surfaces: {
        version: 1,
        module: "usage-stats",
        pages: [{ id: "stats", title: "Stats", slash: ["stats"] }],
        terminals: [],
      },
    }),
    ["transcript", "composer"],
    {
      columns,
      rows: 40,
      settings,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  unmounts.push(() => m.view.unmount());
  await m.actions.run(STATS_OPEN);
  await m.settle();
  const line = (label: string): string =>
    m.view
      .frame()
      .split("\n")
      .find((text) => text.includes(label)) ?? "";
  return { ...m, line, storage };
}

describe("stats page", () => {
  it("fits a phone: short range labels and a models table without the provider column", async () => {
    const m = await mountStats({}, memoryStorage(seeded()), UTC, 40);
    const frame = m.view.frame();
    expect(frame).toContain("30d");
    expect(frame).not.toContain("Last 30 days");
    expect(frame).not.toContain("Provider");
    expect(frame).toContain("Tokens");
    // The figures sit two to a row.
    expect(frame.split("\n").find((text) => text.includes("Requests"))).toContain("Input");
    const lines = frame.split("\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const text of lines) expect(graphemes(text.trimEnd()).length).toBeLessThanOrEqual(40);
  });

  it("totals the chosen range and the keys switch between ranges", async () => {
    const m = await mountStats({});
    expect(m.view.frame()).not.toContain("TRANSCRIPT");
    // 30 days: today's and three weeks ago's request, not the one from two months ago.
    expect(m.line("Requests")).toMatch(/Requests 2\b/u);
    expect(m.line("Input")).toMatch(/Input 3,000\b/u);
    expect(m.line("Cache hits")).toMatch(/Cache hits 17%/u);
    expect(m.line("Cost")).toContain("$1.25+");
    expect(m.line("big")).toMatch(/big\s+responses\s+1\s+1,100\s+\$1\.25/u);
    expect(m.line("bash")).toMatch(/bash\s+2\s+1/u);
    await m.view.user.keyboard("1");
    await m.settle();
    expect(m.line("Requests")).toMatch(/Requests 1\b/u);
    expect(m.line("bash")).toMatch(/bash\s+1\s+1/u);
    expect(m.view.frame()).not.toContain("small");
    await m.view.user.keyboard("3");
    await m.settle();
    expect(m.line("Requests")).toMatch(/Requests 3\b/u);
    expect(m.line("Input")).toMatch(/Input 7,000\b/u);
  });

  it("changes the range from its buttons, for a window with no keyboard", async () => {
    const m = await mountStats({}, memoryStorage(seeded()), {
      ...UTC,
      progress: { reduceMotion: true },
    });
    await m.view.user.press(m.view.getByText(/Last 7 days/u));
    await m.settle();
    expect(m.line("Requests")).toMatch(/Requests 1\b/u);
    await m.view.user.press(m.view.getByText(/Last 90 days/u));
    await m.settle();
    expect(m.line("Requests")).toMatch(/Requests 3\b/u);
  });

  it("switches the chart between tokens, cost, sessions and messages", async () => {
    const m = await mountStats({});
    expect(m.view.frame()).toContain("Tokens per day");
    await m.view.user.keyboard("m");
    await m.settle();
    expect(m.view.frame()).toContain("Cost per day");
    await m.view.user.keyboard("m");
    await m.settle();
    expect(m.view.frame()).toContain("Sessions per day");
  });

  it("follows the number and currency settings and the range lengths", async () => {
    const m = await mountStats({});
    m.config.set(
      testConfig({
        stats: {
          ...UTC.stats,
          currencySymbol: "EUR",
          symbolPosition: "after",
          currencyRate: "0.5",
          costDecimals: 3,
          tokenFormat: "compact",
          rangeMedium: 45,
        },
      }),
    );
    await m.settle();
    expect(m.line("Cost")).toContain("0.625EUR+");
    expect(m.line("Input")).toMatch(/Input 3\.0k\b/u);
    expect(m.line("Last 7 days")).toContain("Last 45 days");
  });

  it("says when the runtime cannot list saved requests", async () => {
    const m = await mountStats({});
    expect(m.view.frame()).toContain("This runtime cannot list saved requests");
  });

  it("reads history on open within its budget and on the read key, then keeps it", async () => {
    const source = new FakeSource();
    const old = session("old", "20");
    for (const n of [1, 2, 3, 4]) source.add(old, n, [callOf("responses", { inputTokens: 10 })]);
    const storage = memoryStorage();
    const m = await mountStats({ stats: source }, storage, {
      stats: { ...UTC.stats, readBudget: 10 },
    });
    await eventually(() => expect(source.reads).toHaveLength(4));
    await m.settle();
    expect(m.view.frame()).toContain("4 earlier requests have no date");
    expect(m.view.frame()).toContain("No requests in this range");
    await m.view.user.keyboard("r");
    await m.settle();
    expect(source.reads).toHaveLength(4);
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).toContain("TRANSCRIPT");
    await eventually(() =>
      expect(JSON.parse(storage.text ?? "{}").sessions.old).toMatchObject({
        high: "4",
        end: true,
      }),
    );
  });

  it("draws saved history on the days its receipts finished and leaves older receipts undated", async () => {
    const source = new FakeSource();
    const old = session("old", "20");
    const day = 86_400_000;
    source.add(old, 1, [callOf("responses", { inputTokens: 10 })]);
    source.add(old, 2, [callOf("responses", { inputTokens: 100 }, null, NOW - 2 * day)]);
    source.add(old, 3, [callOf("responses", { inputTokens: 1000 }, null, NOW)]);
    const m = await mountStats({ stats: source }, memoryStorage(), {
      stats: { ...UTC.stats, readBudget: 10 },
    });
    await eventually(() => expect(source.reads).toHaveLength(3));
    await eventually(() => expect(m.line("Requests")).toMatch(/Requests 2\b/u));
    expect(m.line("Input")).toMatch(/Input 1,100\b/u);
    expect(m.view.frame()).toContain("1 earlier requests have no date");
  });

  it("counts a finished run's tools and messages and counts the request it made on its finish day", async () => {
    const source = new FakeSource();
    const live = session("a", "1");
    source.activeId = "a";
    source.add(live, 1, [callOf("responses", { inputTokens: 10 })]);
    const m = await mountStats({ stats: source }, memoryStorage(JSON.stringify(emptyLedger())));
    m.app.set((s) => ({ ...s, runtime: { profile: "Default", workspace: "/w", model: "gpt-x" } }));
    await m.view.user.keyboard("{Escape}");
    m.emit({ ...at(1), type: "session.opened", title: "t" });
    m.emit({ ...at(2), type: "run.started", runId: "r1" });
    // The session held one request before the run; its receipt has no date, so it is not drawn.
    await eventually(() => expect(source.reads).toEqual(["a-1"]));
    source.add(live, 2, [callOf("responses", { inputTokens: 300, outputTokens: 20 }, 0.5, NOW)]);
    m.emit(
      { ...at(3), type: "message.started", messageId: "u1", role: "user" },
      { ...at(4), type: "message.started", messageId: "m1", role: "assistant" },
      {
        ...at(5),
        type: "toolcall.started",
        messageId: "m1",
        toolCallId: "c1",
        name: "bash",
        input: "",
      },
      { ...at(6), type: "toolcall.finished", toolCallId: "c1", ok: false },
      { ...at(7), type: "run.finished", runId: "r1", status: "done" },
    );
    await eventually(() => expect(source.reads).toEqual(["a-1", "a-2"]));
    await m.actions.run(STATS_OPEN);
    await eventually(() => expect(m.line("Requests")).toMatch(/Requests 1\b/u));
    expect(m.line("Input")).toMatch(/Input 300\b/u);
    expect(m.line("Messages")).toMatch(/Messages 2\b/u);
    expect(m.line("gpt-x")).toMatch(/gpt-x\s+responses\s+1\s+320\s+\$0\.50/u);
    expect(m.line("bash")).toMatch(/bash\s+1\s+1/u);
  });
});
