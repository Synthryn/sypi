import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUsage } from "../../../../../apps/sypi/src/runtime/control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { createStatusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import {
  placement,
  separatorOf,
} from "../../../../../apps/sypi/src/features/statusline/placement.ts";
import { eventually } from "../../../../helpers/eventually.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

const measured = (value: number | null) => ({ value, certainty: "known" as const, source: "test" });
const usageOf = (input: number, output: number, cacheRead: number | null): SessionUsage => ({
  requests: 1,
  input: measured(input),
  output: measured(output),
  cost: measured(null),
  cacheRead: measured(cacheRead),
});

async function mount(
  settings: Record<string, Record<string, unknown>>,
  usage: () => Promise<SessionUsage | undefined> = async () => undefined,
  columns = 100,
) {
  mounted = await mountFeature(createStatusline({ usage: () => usage }), ["statusline"], {
    settings,
    columns,
  });
  return mounted;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 28, 9, 0, 0));
});
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("separator styles", () => {
  it("draws the style between segments, the Separator text for custom, and plain stand-ins in ASCII mode", async () => {
    const t = await mount({
      statusline: { left: "theme,profile", right: "", separatorStyle: "pipe" },
    });
    expect(t.view.frame()).toMatch(/Synthryn Dark\s+\u2502\s+Default/u);
    t.config.set(
      configWith({ statusline: { left: "theme,profile", right: "", separatorStyle: "slash" } }),
    );
    await t.settle();
    expect(t.view.frame()).toMatch(/Synthryn Dark\s+\/\s+Default/u);
    t.config.set(
      configWith({
        statusline: {
          left: "theme,profile",
          right: "",
          separatorStyle: "custom",
          separator: " ~ ",
        },
      }),
    );
    await t.settle();
    expect(t.view.frame()).toMatch(/Synthryn Dark\s+~\s+Default/u);
    expect(separatorOf("powerline", "x", true)).toBe(" >> ");
    expect(separatorOf("powerline", "x", true)).toMatch(/^[\x20-\x7e]+$/u);
    expect(separatorOf("block", "x", false)).toBe(" \u2588 ");
  });
});

describe("position", () => {
  it("sends a side column to the bottom on a narrow terminal, and draws one segment a row otherwise", async () => {
    expect(placement({ position: "side", narrowBelow: 60 }, 45)).toBe("bottom");
    expect(placement({ position: "side", narrowBelow: 60 }, 100)).toBe("side");
    expect(placement({ position: "top", narrowBelow: 60 }, 45)).toBe("top");
    const t = await mount({ statusline: { left: "theme,profile", right: "", position: "side" } });
    const rows = t.view.frame().split("\n");
    const theme = rows.findIndex((row) => row.includes("Synthryn Dark"));
    expect(theme).toBeGreaterThanOrEqual(0);
    expect(rows[theme]).not.toContain("Default");
    expect(rows.some((row) => row.includes("Default"))).toBe(true);
  });
});

describe("usage segments", () => {
  it("shows input, output and total tokens, and the cache read with its hit share", async () => {
    const t = await mount({ statusline: { left: "tokens,cache", right: "" } }, async () =>
      usageOf(10_000, 2_000, 4_000),
    );
    await eventually(() => expect(t.view.frame()).toContain("in 10k out 2.0k total 12k"));
    expect(t.view.frame()).toContain("cache 40% (4.0k read)");
  });

  it("hides the cache segment when no call reported cache reads", async () => {
    const t = await mount({ statusline: { left: "tokens,cache", right: "" } }, async () =>
      usageOf(1_000, 100, null),
    );
    await eventually(() => expect(t.view.frame()).toContain("total 1.1k"));
    expect(t.view.frame()).not.toContain("cache");
  });

  it("times the turn and the session, and reports output tokens a second over the turn", async () => {
    let totals = usageOf(1_000, 100, null);
    let reads = 0;
    const t = await mount({ statusline: { left: "elapsed,rate", right: "" } }, async () => {
      reads++;
      return totals;
    });
    t.client.switchSession("a");
    t.emit({ sessionId: "a", seq: 1, type: "session.opened", title: "t" });
    // The output already counted when the turn starts is the baseline for its rate.
    await eventually(() => expect(reads).toBeGreaterThan(0));
    t.emit({ sessionId: "a", seq: 2, type: "run.started", runId: "r1" });
    await t.settle();
    expect(t.view.frame()).toContain("turn 0s session 0s");
    vi.setSystemTime(new Date(2026, 10, 28, 9, 0, 4));
    totals = usageOf(2_000, 500, null);
    t.emit({ sessionId: "a", seq: 3, type: "run.finished", runId: "r1", status: "done" });
    await eventually(() => expect(t.view.frame()).toMatch(/\b10\d tok\/s/u));
    expect(t.view.frame()).toContain("turn 4s session 4s");
    vi.setSystemTime(new Date(2026, 10, 28, 9, 1, 0));
    t.emit({ sessionId: "a", seq: 4, type: "run.started", runId: "r2" });
    await t.settle();
    expect(t.view.frame()).toContain("turn 0s session 4s");
  });
});

describe("model formats", () => {
  const model = "anthropic/claude-sonnet-4-5-20250929";
  const shown = async (modelFormat: string) => {
    const t = await mount({ statusline: { left: "model", right: "", modelFormat } });
    t.app.set((state) => ({
      ...state,
      runtime: { profile: "p", workspace: "/w", model, effort: "high" },
    }));
    await t.settle();
    return t.view.frame();
  };

  it("draws the id, or the short name without provider and date, with effort or provider on request", async () => {
    expect(await shown("id")).toContain(model);
    await mounted?.view.unmount();
    const short = await shown("short");
    expect(short).toContain("claude-sonnet-4-5");
    expect(short).not.toContain("20250929");
    expect(short).not.toContain("anthropic");
    await mounted?.view.unmount();
    expect(await shown("short+provider")).toContain("claude-sonnet-4-5 (anthropic)");
    await mounted?.view.unmount();
    expect(await shown("short+effort")).toContain("high");
  });
});

describe("provider icon and effort segment", () => {
  const model = "anthropic/claude-sonnet-4-5-20250929";
  const shown = async (statusline: Record<string, unknown>) => {
    const t = await mount({ statusline: { right: "", ...statusline } });
    t.app.set((state) => ({
      ...state,
      runtime: { profile: "p", workspace: "/w", model, effort: "high" },
    }));
    await t.settle();
    return t.view.frame();
  };

  it("puts the provider's icon before the model only when asked, and draws effort alone", async () => {
    const plain = await shown({ left: "model,effort", modelFormat: "short" });
    expect(plain).toMatch(/claude-sonnet-4-5\s+\S\s+high/u);
    expect(plain).not.toContain("\u2735");
    await mounted?.view.unmount();
    expect(await shown({ left: "model", modelFormat: "short", providerIcon: true })).toMatch(
      /\u2735 claude-sonnet-4-5/u,
    );
  });

  it("draws the ascii separator style as > even outside ASCII mode", async () => {
    const t = await mount({
      statusline: { left: "theme,profile", right: "", separatorStyle: "ascii" },
    });
    expect(t.view.frame()).toMatch(/Synthryn Dark\s+>\s+Default/u);
  });
});

describe("the app version and the overflow mark", () => {
  it("draws the app's own version, and a quiet ellipsis when listed segments do not fit", async () => {
    const wide = await mount({ statusline: { left: "runtime", right: "version" } });
    expect(wide.view.frame()).toMatch(/v\d+\.\d+\.\d+/u);
    expect(wide.view.frame()).not.toContain("\u2026");
    await wide.view.unmount();
    const narrow = await mount(
      { statusline: { left: "runtime,theme,profile", right: "version,model,clock" } },
      undefined,
      30,
    );
    const bar =
      narrow.view
        .frame()
        .split("\n")
        .filter((row) => row.trim() !== "")
        .at(-1) ?? "";
    expect(bar).toContain("\u2026");
  });
});
