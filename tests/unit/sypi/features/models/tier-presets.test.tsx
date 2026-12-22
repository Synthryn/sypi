import { describe, expect, it } from "vitest";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { account, entry, GROQ_LARGE, GROQ_SMALL, mountModels, provider } from "./harness.tsx";

const GPT = entry("openai", "OpenAI", "GPT Five");
const CLAUDE = entry("anthropic", "Anthropic", "Claude Four");

const source = (current = GPT.key) =>
  inMemoryModels({
    models: [GPT, CLAUDE, GROQ_LARGE, GROQ_SMALL],
    providers: [
      provider("openai", "OpenAI", "api-key", [account("openai", GPT.model)]),
      provider("anthropic", "Anthropic", "api-key", [account("anthropic", CLAUDE.model)]),
      provider("groq", "Groq", "api-key", [account("groq", GROQ_LARGE.model)]),
    ],
    current,
  });

const open = async (models = source(), settings = {}) => {
  const m = await mountModels(models, settings);
  await m.actions.run("model.pick");
  await m.settle();
  return { m, models };
};

describe("the tier control of the model page", () => {
  it("shows beside an OpenAI model and cycles the OpenAI tier setting", async () => {
    const { m } = await open();
    expect(m.frame()).toContain("Service tier: unset");
    await m.keys("tier{Enter}");
    expect(m.tiers).toEqual([["models.tierOpenai", "auto"]]);
    expect(m.frame()).toContain("Service tier: auto");
    await m.keys("{Enter}");
    expect(m.tiers.at(-1)).toEqual(["models.tierOpenai", "default"]);
  });

  it("shows the Anthropic tier, with Anthropic's own values, for an Anthropic model", async () => {
    const { m } = await open(source(CLAUDE.key));
    await m.keys("tier{Enter}{Enter}{Enter}{Enter}");
    expect(m.tiers).toEqual([
      ["models.tierAnthropic", "auto"],
      ["models.tierAnthropic", "standard_only"],
      ["models.tierAnthropic", "fast"],
      ["models.tierAnthropic", "unset"],
    ]);
  });

  it("is left out for a model whose provider has no tier", async () => {
    const { m } = await open(source(GROQ_LARGE.key));
    expect(m.frame()).toContain("Groq Large");
    expect(m.frame()).not.toContain("Service tier");
  });
});

const preset = (model: typeof GROQ_SMALL, effort = "") => ({
  credential: model.credentialId,
  model: `ref-${model.model}`,
  label: model.name,
  effort,
});

describe("model presets", () => {
  it("lists the saved presets in the model page", async () => {
    const { m } = await open(source(), { model: { presets: { quick: preset(GROQ_SMALL) } } });
    await m.keys("quick");
    expect(m.frame()).toContain("quick");
    expect(m.frame()).toContain("Groq Small");
  });

  it("a typed name offers to keep the model in use under it, and saves its references", async () => {
    const { m } = await open();
    await m.keys("work");
    expect(m.frame()).toContain('Save "work" as a preset');
    await m.keys("{Enter}");
    expect(m.config.get().modelPresets.presets["work"]).toEqual({
      credential: GPT.credentialId,
      model: `ref-${GPT.model}`,
      label: "GPT Five",
      effort: "",
    });
  });

  it("naming a saved preset offers to update or delete it, and delete removes it", async () => {
    const { m } = await open(source(), { model: { presets: { quick: preset(GROQ_SMALL) } } });
    await m.keys("quick");
    expect(m.frame()).toContain('Update preset "quick"');
    expect(m.frame()).toContain('Delete preset "quick"');
    await m.keys("{ArrowDown}{ArrowDown}{Enter}");
    expect(m.config.get().modelPresets.presets).toEqual({});
  });

  it("the preset action switches to the model of the preset with its effort", async () => {
    const models = source();
    const m = await mountModels(models, {
      model: { presets: { deep: preset(GROQ_LARGE, "low"), quick: preset(GROQ_SMALL) } },
    });
    expect(await m.actions.run("model.preset", "deep")).toMatchObject({ ok: true });
    expect(models.selected.at(-1)?.entry.name).toBe("Groq Large");
    expect(models.selected.at(-1)?.controls).toEqual({ effort: "low" });
    await m.actions.run("model.preset", "quick");
    expect(models.selected.at(-1)?.entry.name).toBe("Groq Small");
  });

  it("the preset action refuses a name that is not saved and a preset whose model is gone", async () => {
    const models = source();
    const gone = { credential: "credential-gone", model: "ref-gone", label: "Gone", effort: "" };
    const m = await mountModels(models, {
      model: { presets: { old: gone, quick: preset(GROQ_SMALL) } },
    });
    expect(await m.actions.run("model.preset", "nothing")).toMatchObject({ ok: false });
    expect(await m.actions.run("model.preset", "old")).toMatchObject({ ok: false });
    expect(models.selected).toEqual([]);
    expect(await m.actions.run("model.preset", "quick")).toMatchObject({ ok: true });
  });

  it("the preset action without a name opens the model page", async () => {
    const m = await mountModels(source(), { model: { presets: { quick: preset(GROQ_SMALL) } } });
    await m.actions.run("model.preset");
    await m.settle();
    await m.keys("quick");
    expect(m.frame()).toContain("quick");
    expect(m.frame()).toContain("Choose model");
  });
});
