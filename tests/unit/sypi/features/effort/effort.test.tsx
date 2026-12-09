import { describe, expect, it } from "vitest";
import type { ModelEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { mountModels } from "../models/harness.tsx";
import { effortFeature } from "../../../../../apps/sypi/src/features/effort/index.ts";
import { createEffortOnce } from "../../../../../apps/sypi/src/features/effort/once.ts";
import {
  effortFor,
  parseEffort,
  withLevel,
} from "../../../../../apps/sypi/src/features/effort/model.ts";

const model = (efforts: string[], extra: Partial<ModelEntry> = {}): ModelEntry => ({
  key: "credential-demo/m",
  credentialId: "credential-demo",
  provider: "demo",
  providerLabel: "Demo",
  billing: "API billing",
  model: "demo-m",
  name: "Demo M",
  contextWindow: null,
  maxOutputTokens: null,
  tools: true,
  vision: null,
  efforts,
  thinking: [],
  pricing: null,
  ...extra,
});

const source = (efforts: string[], extra: Partial<ModelEntry> = {}) =>
  inMemoryModels({
    providers: [
      {
        id: "demo",
        flow: "api-key",
        label: "Demo",
        requires: [],
        secretOptional: false,
        accounts: [
          {
            credentialId: "credential-demo",
            accountId: "demo",
            model: "demo-m",
            billing: "API billing",
          },
        ],
      },
    ],
    models: [model(efforts, extra)],
    current: "credential-demo/m",
  });

async function mount(efforts: string[], settings = {}, extra: Partial<ModelEntry> = {}) {
  const models = source(efforts, extra);
  const once = createEffortOnce();
  const m = await mountModels(models, settings);
  effortFeature({ source: models, once }).install(m);
  return { m, models, once };
}

describe("/effort", () => {
  it("maps the levels to the model's own words, max being the highest it takes", () => {
    expect(effortFor("high", ["low", "high"])).toBe("high");
    expect(effortFor("medium", ["low", "high"])).toBeUndefined();
    expect(effortFor("max", ["minimal", "low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(effortFor("max", [])).toBeUndefined();
    expect(parseEffort("HIGH next")).toEqual({ level: "high", once: true });
    expect(parseEffort("default")).toEqual({ level: undefined, once: false });
    expect(parseEffort("turbo")).toBeUndefined();
    expect(parseEffort("high later")).toBeUndefined();
    const efforts = { efforts: ["low", "high"] };
    expect(withLevel({ effort: "low", thinking: "on" }, { effort: "high" }, efforts)).toEqual({
      effort: "high",
      thinking: "on",
    });
    expect(withLevel({ effort: "low" }, undefined, efforts)).toBeUndefined();
  });

  it("holds for the session and the status line names it beside the model", async () => {
    const { m, models } = await mount(["low", "medium", "high"]);
    expect(m.frame()).toContain("demo-m");
    expect(m.frame()).not.toContain("(high)");
    expect(await m.actions.run("model.effort", "high")).toMatchObject({ ok: true });
    await m.settle();
    expect(models.selected.at(-1)?.controls).toEqual({ effort: "high" });
    expect(m.frame()).toContain("demo-m (high)");
    await m.actions.run("model.effort", "default");
    await m.settle();
    expect(models.selected.at(-1)?.controls).toBeUndefined();
    expect(m.frame()).not.toContain("(high)");
  });

  it("the cycle key steps default, low, medium, high and back, skipping words the model lacks", async () => {
    const { m, models } = await mount(["low", "high"]);
    const seen: unknown[] = [];
    for (let step = 0; step < 4; step++) {
      expect(await m.actions.run("model.effortCycle")).toMatchObject({ ok: true });
      await m.settle();
      seen.push(models.selected.at(-1)?.controls?.effort);
    }
    expect(seen).toEqual(["low", "high", undefined, "low"]);
  });

  it("applies to the next prompt only: it is put back once that prompt is admitted", async () => {
    const { m, models, once } = await mount(["low", "medium", "high"]);
    await m.actions.run("model.effort", "low");
    await m.actions.run("model.effort", "high next");
    await m.settle();
    expect(models.selected.at(-1)?.controls).toEqual({ effort: "high" });
    expect(once.armed()).toBe(true);
    await once.restore();
    await m.settle();
    expect(models.selected.at(-1)?.controls).toEqual({ effort: "low" });
    expect(m.frame()).toContain("demo-m (low)");
    expect(once.armed()).toBe(false);
  });

  it("a session-wide choice cancels a waiting one-prompt effort", async () => {
    const { m, models, once } = await mount(["low", "high"]);
    await m.actions.run("model.effort", "low next");
    await m.actions.run("model.effort", "high");
    expect(once.armed()).toBe(false);
    await once.restore();
    expect(models.selected.at(-1)?.controls).toEqual({ effort: "high" });
  });

  it("refuses a level the model does not take, and says what it takes", async () => {
    const { m, models } = await mount(["low", "high"]);
    expect(await m.actions.run("model.effort", "medium")).toEqual({
      ok: false,
      reason: "Demo M takes low, high.",
    });
    expect(models.selected).toEqual([]);
    const none = await mount([]);
    expect(await none.m.actions.run("model.effort", "high")).toMatchObject({
      reason: "Demo M takes no reasoning effort.",
    });
    expect(await none.m.actions.run("model.effort", "sideways")).toMatchObject({ ok: false });
  });

  it("gives a budget model the budget set for the level, held to its range", async () => {
    const budget = { min: 128, max: 32_768 };
    const { m, models } = await mount(
      [],
      { effort: { budgets: { low: 64, high: 8192, max: 99_999 } } },
      { budget },
    );
    expect(await m.actions.run("model.effort", "high")).toMatchObject({
      ok: true,
      message: "Reasoning effort: 8192 token budget.",
    });
    expect(models.selected.at(-1)?.controls).toEqual({ budget: 8192 });
    await m.actions.run("model.effort", "low");
    expect(models.selected.at(-1)?.controls).toEqual({ budget: 128 });
    await m.actions.run("model.effort", "max");
    expect(models.selected.at(-1)?.controls).toEqual({ budget: 32_768 });
    expect(await m.actions.run("model.effort", "medium")).toEqual({
      ok: false,
      reason: "Demo M takes a thinking budget: set effort.budgets for medium.",
    });
    await m.actions.run("model.effort", "default");
    expect(models.selected.at(-1)?.controls).toBeUndefined();
  });

  it("without a level lists the model's levels and shows the chosen one", async () => {
    const { m, models } = await mount(["low", "high"]);
    expect(await m.actions.run("model.effort", "")).toMatchObject({ ok: true });
    await m.settle();
    expect(m.frame()).toContain("low");
    expect(m.frame()).toContain("high");
    await m.keys("high{Enter}");
    await m.settle();
    expect(models.selected.at(-1)?.controls).toEqual({ effort: "high" });
    expect(m.frame()).toContain("high");
    const none = await mount([]);
    expect(await none.m.actions.run("model.effort", "")).toEqual({
      ok: false,
      reason: "Demo M takes no reasoning effort.",
    });
  });

  it("words the status segment by its setting; empty shows the model alone", async () => {
    const worded = await mount(["low", "high"], { effort: { format: "{effort} on {model}" } });
    await worded.m.actions.run("model.effort", "high");
    await worded.m.settle();
    expect(worded.m.frame()).toContain("high on demo-m");
    const plain = await mount(["low", "high"], { effort: { format: "" } });
    await plain.m.actions.run("model.effort", "high");
    await plain.m.settle();
    expect(plain.m.frame()).not.toContain("high");
  });
});
