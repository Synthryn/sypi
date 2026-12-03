import { describe, expect, it } from "vitest";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { account, entry, mountModels, provider } from "./harness.tsx";

const OPUS = entry("anthropic", "Anthropic", "Opus Five", {
  tiers: [{ id: "auto" }, { id: "standard_only" }, { id: "fast", multiplier: 6 }],
});
const REFUSED = entry("anthropic", "Anthropic", "Haiku Four", {
  tiers: [{ id: "auto" }],
  tierRefused: "haiku-four does not take fast",
});
const CHOSEN = entry("anthropic", "Anthropic", "Sonnet Five", {
  tiers: [{ id: "auto" }, { id: "fast", multiplier: 6 }],
  chosenTier: "fast",
});
const PLAIN = entry("anthropic", "Anthropic", "Plain Model");

const open = async (current = OPUS.key, settings = {}, columns = 150) => {
  const source = inMemoryModels({
    models: [OPUS, REFUSED, CHOSEN, PLAIN],
    providers: [provider("anthropic", "Anthropic", "api-key", [account("anthropic", OPUS.model)])],
    current,
  });
  const m = await mountModels(source, settings, { columns, rows: 40 });
  await m.actions.run("model.pick");
  await m.settle();
  return m;
};

describe("service tiers in the model picker", () => {
  it("lists the tiers a model takes with their price, the chosen tier, and a calm refusal", async () => {
    const frame = (await open()).frame();
    expect(frame).toContain("tiers: auto/standard_only/fast 6x");
    expect(frame).toContain("tier fast");
    expect(frame).toContain("chosen tier not offered");
  });

  it("follows showCost and stays readable at 45 columns", async () => {
    expect((await open(OPUS.key, { models: { showCost: false } })).frame()).not.toContain("tiers:");
    expect((await open(OPUS.key, {}, 45)).frame()).toContain("tier fast");
  });

  it("steps the model in use through its tiers into models.modelTiers, then clears it", async () => {
    const m = await open();
    expect(m.frame()).toContain("Tier for Opus Five: provider default");
    await m.keys("Tier for{Enter}");
    expect(m.frame()).toContain("Tier for Opus Five: auto");
    await m.keys("{Enter}{Enter}");
    expect(m.config.get().models.requestTuning.modelTiers).toEqual({ "opus-five": "fast" });
    await m.keys("{Enter}");
    expect(m.modelTierWrites).toEqual([
      ["opus-five", "auto"],
      ["opus-five", "standard_only"],
      ["opus-five", "fast"],
      ["opus-five", undefined],
    ]);
    expect(m.config.get().models.requestTuning.modelTiers).toBeUndefined();
  });

  it("clears a stored tier the model does not take instead of stepping from it", async () => {
    const m = await open(REFUSED.key, { models: { modelTiers: { "haiku-four": "fast" } } });
    expect(m.frame()).toContain("Tier for Haiku Four: fast");
    await m.keys("Tier for{Enter}");
    expect(m.modelTierWrites).toEqual([["haiku-four", undefined]]);
  });

  it("offers no tier entry for a model without tiers", async () => {
    expect((await open(PLAIN.key)).frame()).not.toContain("Tier for");
  });
});
