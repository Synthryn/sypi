import { describe, expect, it } from "vitest";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { account, entry, mountModels, provider } from "./harness.tsx";

const OPUS = entry("anthropic", "Anthropic", "Opus Five", {
  contextWindowOptions: [
    {
      tokens: 200_000,
      inputPricePerMTok: 5,
      outputPricePerMTok: 25,
      standard: true,
      note: "included",
      verified: true,
    },
    {
      tokens: 1_048_576,
      inputPricePerMTok: 10,
      outputPricePerMTok: 37.5,
      standard: false,
      note: "long-context beta",
      verified: false,
      warning: "doubles the price above 200k",
    },
  ],
  contextWindowWarning: "this window is a paid beta",
});
const PLAIN = entry("anthropic", "Anthropic", "Plain Model");

const open = async (current = OPUS.key, settings = {}, columns = 150) => {
  const source = inMemoryModels({
    models: [OPUS, PLAIN],
    providers: [provider("anthropic", "Anthropic", "api-key", [account("anthropic", OPUS.model)])],
    current,
  });
  const m = await mountModels(source, settings, { columns, rows: 40 });
  await m.actions.run("model.pick");
  await m.settle();
  return m;
};

describe("context window options in the model picker", () => {
  it("lists each window with exact tokens, prices, standard marker, note and warnings", async () => {
    const frame = (await open()).frame();
    expect(frame).toContain("Context window for Opus Five");
    expect(frame).toContain("200,000 tokens (chosen)");
    expect(frame).toContain("1,048,576 tokens");
    expect(frame).toContain("standard");
    expect(frame).toContain("$5 in / $25 out per MTok");
    expect(frame).toContain("$10 in / $37.5 out per MTok");
    expect(frame).toContain("long-context beta");
    expect(frame).toContain("doubles the price above 200k");
    expect(frame).toContain("this window is a paid beta");
  });

  it("saves the exact tokens of a non-standard window, keeping other models' windows", async () => {
    const m = await open(OPUS.key, { models: { contextWindows: { "plain-model": 64_000 } } });
    await m.keys("1,048,576{Enter}");
    expect(m.windowWrites).toEqual([["opus-five", 1_048_576]]);
    expect(m.config.get().models.requestTuning.contextWindows).toEqual({
      "plain-model": 64_000,
      "opus-five": 1_048_576,
    });
    expect(m.frame()).toContain("1,048,576 tokens (chosen)");
  });

  it("choosing the standard window removes the key and keeps the others", async () => {
    const m = await open(OPUS.key, {
      models: { contextWindows: { "opus-five": 1_048_576, "plain-model": 64_000 } },
    });
    await m.keys("200,000{Enter}");
    expect(m.windowWrites).toEqual([["opus-five", undefined]]);
    expect(m.config.get().models.requestTuning.contextWindows).toEqual({ "plain-model": 64_000 });
  });

  it("offers no window control for a model without options", async () => {
    expect((await open(PLAIN.key)).frame()).not.toContain("Context window for");
  });

  it("stays readable at 45 columns", async () => {
    const frame = (await open(OPUS.key, {}, 45)).frame();
    expect(frame).toContain("1,048,576 tokens");
  });
});
