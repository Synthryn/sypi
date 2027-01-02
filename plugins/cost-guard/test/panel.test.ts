import { afterEach, expect, it } from "vitest";
import { panelText, rig, scopeOf } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const make = (...args: Parameters<typeof rig>) => {
  const box = rig(...args);
  boxes.push(box);
  return box;
};

it("/budget draws today and this month by model with bars scaled to the biggest spender", async () => {
  const box = make({ dailyLimit: 10, barWidth: 10 });
  await box.usage({ model: "big", costUsd: 4, input: 2000, output: 500 });
  await box.usage({ model: "small", costUsd: 1, input: 100, output: 50 });
  await box.guard.command("occ", scopeOf(), "");
  const text = panelText(box);
  expect(text).toContain("Today · 2026-11-28: $5.00");
  expect(text).toContain("This month · 2026-11: $5.00");
  expect(text).toContain("big   ██████████     $4.00  2.5k tok  1 req");
  expect(text).toContain("small ███░░░░░░░     $1.00  150 tok  1 req");
});

it("bars use the configured glyphs and width, and unpriced models are called out", async () => {
  const box = make({ dailyLimit: 10, barWidth: 5, barFull: "#", barEmpty: "-" });
  await box.usage({ model: "mystery", input: 10, output: 10 });
  await box.guard.command("occ", scopeOf(), "");
  expect(panelText(box)).toContain("-----");
  expect(panelText(box)).toContain("(1 unpriced)");
  expect(panelText(box)).toContain("had no price");
});

it("the raise button raises, says so, and the panel then shows the larger limit", async () => {
  const box = make({ sessionLimit: 2, raiseAmount: 3, barWidth: 10 });
  await box.usage({ costUsd: 2 });
  await box.guard.command("occ", scopeOf(), "");
  expect(panelText(box)).toContain("■ session");
  const out = await box.guard.action({
    occurrenceId: "occ",
    scope: scopeOf(),
    nodeId: "raise",
    value: { kind: "press" },
  } as never);
  expect(out.status).toContain("Raised every limit for this session by $3.00");
  expect(panelText(box)).toContain("$2.00 / $5.00");
  expect(panelText(box)).toContain("●");
});

it("an unknown /budget argument is refused", async () => {
  const box = make();
  await expect(box.guard.command("occ", scopeOf(), "bogus")).rejects.toThrow("Use /budget");
});

it("/budget says that no limit is active and how to set one, until there is one", async () => {
  const open = async (settings?: Parameters<typeof make>[0]) => {
    const box = make(settings);
    await box.guard.command("occ", scopeOf(), "");
    return panelText(box);
  };
  const without = await open();
  expect(without).toContain("No limit is active");
  expect(without).toContain("Set the first limit");
  expect(await open({ dailyTokenLimit: 1000 })).not.toContain("No limit is active");
});
