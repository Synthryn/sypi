import { afterEach, describe, expect, it } from "vitest";
import type {
  ContextView,
  RuntimeControl,
  SessionUsage,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { mountFeature } from "../testing.tsx";
import { USAGE_OPEN, usageFeature } from "../../../../../apps/sypi/src/features/usage/index.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const TOTALS: SessionUsage = {
  requests: 3,
  input: { value: 12_345, certainty: "known", source: "reported by the provider for every call" },
  output: { value: 678, certainty: "estimated", source: "at least: reported for 2 of 3 calls" },
  cost: { value: null, certainty: "unavailable", source: "no provider reported a cost" },
};

const CONTEXT: ContextView = {
  phase: "ready",
  ratio: 0.25,
  reason: "context within limits",
  requestId: "r1",
  summary: undefined,
  replaced: undefined,
  input: { value: 32_000, certainty: "estimated", source: "local byte estimate" },
  window: { value: 128_000, certainty: "known", source: "model catalogue" },
};

async function mountUsage(control: Partial<RuntimeControl>) {
  const m = await mountFeature(
    usageFeature({ control: control as RuntimeControl }),
    ["transcript", "composer"],
    {
      columns: 120,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  unmounts.push(() => m.view.unmount());
  await m.actions.run(USAGE_OPEN);
  await m.settle();
  /** The screen line holding `label`. */
  const line = (label: string): string =>
    m.view
      .frame()
      .split("\n")
      .find((row) => row.includes(label)) ?? "";
  return { ...m, line };
}

describe("usage and context view", () => {
  it("tags each number known, estimated or unavailable with its source", async () => {
    const m = await mountUsage({
      usage: () => Promise.resolve(TOTALS),
      context: () => Promise.resolve(CONTEXT),
    });
    expect(m.view.frame()).not.toContain("TRANSCRIPT");
    expect(m.line("Input tokens")).toMatch(/12,345\s+▐known▌\s+reported by the provider/u);
    expect(m.line("Output tokens")).toMatch(/678\s+▐estimated▌\s+at least/u);
    expect(m.line("Cost")).toMatch(/n\/a\s+▐unavailable▌\s+no provider reported a cost/u);
    expect(m.line("Last request")).toMatch(/32,000\s+▐estimated▌\s+local byte estimate/u);
    expect(m.line("Window allows")).toMatch(/128,000\s+▐known▌\s+model catalogue/u);
    expect(m.line("Share used")).toMatch(/25%\s+▐estimated▌/u);
  });

  it("says when the runtime reports no usage and nothing was measured", async () => {
    const m = await mountUsage({});
    expect(m.view.frame()).toContain("This runtime does not report usage");
    expect(m.view.frame()).toContain("No request measured yet");
  });

  it("follows its labels and closes with Escape", async () => {
    const m = await mountUsage({
      usage: () => Promise.resolve(TOTALS),
      context: () => Promise.resolve(CONTEXT),
    });
    m.config.set(testConfig({ usage: { estimated: "approx", missing: "--", output: "Out" } }));
    await m.settle();
    expect(m.line("Out")).toMatch(/678\s+▐approx▌/u);
    expect(m.line("Cost")).toMatch(/--\s+▐unavailable▌/u);
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).toContain("TRANSCRIPT");
  });
});
