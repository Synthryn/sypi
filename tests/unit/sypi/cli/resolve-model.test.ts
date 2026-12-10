import { describe, expect, it } from "vitest";
import {
  applyLaunchModel,
  resolveModel,
} from "../../../../apps/sypi/src/features/models/resolve.ts";
import type { ModelEntry, ModelsSource } from "../../../../apps/sypi/src/runtime/models.ts";

const entry = (key: string, name: string, extra: Partial<ModelEntry> = {}): ModelEntry => ({
  key,
  credentialId: `c-${key}`,
  provider: "acme",
  providerLabel: "Acme",
  billing: "API billing",
  model: `id-${key}`,
  name,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  efforts: [],
  thinking: [],
  pricing: null,
  ...extra,
});

const models = [
  entry("k1", "Swift One", { efforts: ["low", "medium", "high"] }),
  entry("k2", "Swift Two"),
  entry("k3", "Deep Think"),
];

function source(current = "k1") {
  const selected: { entry: ModelEntry; controls: unknown }[] = [];
  const src = {
    models: () => Promise.resolve({ ok: true as const, models, current, failures: [] }),
    refs: (e: ModelEntry) =>
      Promise.resolve({ ok: true as const, credential: e.credentialId, model: e.model }),
    controls: () => Promise.resolve(undefined),
    select: (e: ModelEntry, controls: unknown) => {
      selected.push({ entry: e, controls });
      return Promise.resolve({ ok: true as const });
    },
  } as unknown as ModelsSource;
  return { src, selected };
}

const roles = { fast: { credential: "c-k3", model: "id-k3", label: "", effort: "" } };

describe("--model resolution", () => {
  it("takes an exact key or id, then an exact name, then a role, then search words", async () => {
    const { src } = source();
    const pick = async (query: string) => {
      const found = await resolveModel(query, src, roles);
      return found.ok ? found.entry.key : found.reason;
    };
    expect(await pick("k2")).toBe("k2");
    expect(await pick("id-k3")).toBe("k3");
    expect(await pick("swift two")).toBe("k2");
    expect(await pick("fast")).toBe("k3");
    expect(await pick("deep")).toBe("k3");
  });

  it("refuses an ambiguous search naming the candidates, and an empty or unbound one", async () => {
    const { src } = source();
    const many = await resolveModel("swift", src, roles);
    expect(many).toMatchObject({ ok: false });
    expect(many.ok ? "" : many.reason).toMatch(
      /matches 2 models.*Swift One \[k1\].*Swift Two \[k2\]/u,
    );
    expect(await resolveModel("zzz", src, roles)).toEqual({
      ok: false,
      reason: 'no model matches "zzz"',
    });
    const unbound = await resolveModel("slow", src, roles);
    expect(unbound.ok ? "" : unbound.reason).toMatch(/no model is bound to the slow role/u);
  });
});

describe("launching on a model and effort", () => {
  const config = { roles, effortBudgets: {} };

  it("selects the model once, with the effort word the model uses", async () => {
    const { src, selected } = source("k3");
    expect(
      await applyLaunchModel(src, config, { model: "Swift One", effort: "high" }),
    ).toBeUndefined();
    expect(selected).toEqual([{ entry: models[0], controls: { effort: "high" } }]);
  });

  it("changes only the effort of the current model when no model is named", async () => {
    const { src, selected } = source("k1");
    await applyLaunchModel(src, config, { model: undefined, effort: "low" });
    expect(selected[0]?.entry.key).toBe("k1");
    expect(selected[0]?.controls).toEqual({ effort: "low" });
  });

  it("switches nothing when the model has no effort control", async () => {
    const { src, selected } = source();
    const failure = await applyLaunchModel(src, config, { model: "k2", effort: "high" });
    expect(failure).toBe("Swift Two has no effort control");
    expect(selected).toEqual([]);
  });

  it("names the account setting for an id the account leaves out, instead of guessing a neighbour", async () => {
    const notice =
      "Showing the 3 models your OpenRouter account allows. Change providers at openrouter.ai/settings/privacy";
    const src = {
      models: () =>
        Promise.resolve({
          ok: true as const,
          models,
          current: "k1",
          failures: [],
          narrowed: [{ provider: "OpenRouter", notice, models: ["swift/three"] }],
        }),
    } as unknown as ModelsSource;
    const found = await resolveModel("swift/three", src, roles);
    expect(found).toEqual({
      ok: false,
      reason: `"swift/three" is not allowed by your OpenRouter account. ${notice}`,
    });
    // Ids the account does list still resolve.
    expect(await resolveModel("id-k2", src, roles)).toMatchObject({
      ok: true,
      entry: { key: "k2" },
    });
  });
});
