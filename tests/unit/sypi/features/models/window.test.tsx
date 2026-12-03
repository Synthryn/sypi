import { describe, expect, it } from "vitest";
import { account, entry, mountModels, provider } from "./harness.tsx";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";

const CHOSEN = entry("zeta", "Zeta", "Zeta Wide", {
  contextWindow: 1_000_000,
  chosenContextWindow: 500_000,
  fullWindowInputUsd: 1.5,
  pricing: { input: 3, output: 15 },
});
const REFUSED = entry("zeta", "Zeta", "Zeta Tiny", {
  contextWindow: 200_000,
  contextWindowRefused: "900000 tokens is more than the 200000 this model supports",
});

const open = async (settings = {}, columns = 150, models = [CHOSEN, REFUSED]) => {
  const source = inMemoryModels({
    models,
    providers: [provider("zeta", "Zeta", "api-key", [account("zeta", CHOSEN.model)])],
    current: CHOSEN.key,
  });
  const m = await mountModels(source, settings, { columns, rows: 40 });
  await m.actions.run("model.pick");
  await m.settle();
  return m.frame();
};

describe("the model picker and a chosen context window", () => {
  it("shows the window the person chose and what filling it costs, in place of the standard window", async () => {
    const frame = await open();
    expect(frame).toContain("500k window (chosen)");
    expect(frame).toContain("$1.5 to fill it");
    expect(frame).not.toContain("1M context");
  });

  it("never calls a tiny fill cost free", async () => {
    const cheap = entry("zeta", "Zeta", "Zeta Wide", {
      contextWindow: 1_000_000,
      chosenContextWindow: 8_000,
      fullWindowInputUsd: 0.0004,
      pricing: { input: 0.05, output: 0.1 },
    });
    const frame = await open({}, 150, [cheap]);
    expect(frame).toContain("$<0.001 to fill it");
    expect(frame).not.toContain("$0 to fill it");
  });

  it("says calmly why a chosen window is not used, and still shows the standard one", async () => {
    const frame = await open();
    expect(frame).toContain("chosen window too large");
    expect(frame).toContain("200k context");
  });

  it("follows showCost and showContext", async () => {
    const frame = await open({ models: { showCost: false, showContext: false } });
    expect(frame).not.toContain("to fill it");
    expect(frame).not.toContain("window (chosen)");
    expect(frame).not.toContain("too large");
  });

  it("keeps the note readable at 45 columns", async () => {
    const frame = await open({}, 45);
    expect(frame).toContain("500k window (chosen)");
    expect(frame).toContain("too large");
  });
});
