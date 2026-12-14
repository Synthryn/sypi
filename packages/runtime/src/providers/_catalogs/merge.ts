import type { ProviderModelInfo } from "../_shared/model-info.ts";
import type { CatalogModel } from "./entry.ts";

/** A model the provider listed, seen as catalog facts: a `null` means it did not say. */
export function listedFacts(model: ProviderModelInfo): CatalogModel {
  const { reasoning } = model;
  return {
    name: model.name,
    ...(model.contextWindow === null ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxOutputTokens === null ? {} : { maxOutputTokens: model.maxOutputTokens }),
    ...(model.tools === null ? {} : { tools: model.tools }),
    ...(model.vision === null ? {} : { vision: model.vision }),
    ...(reasoning === null
      ? {}
      : {
          reasoning: {
            efforts: [...reasoning.efforts],
            thinking: [...reasoning.thinking],
            ...(reasoning.budget === undefined
              ? {}
              : { budgetMin: reasoning.budget.min, budgetMax: reasoning.budget.max }),
          },
        }),
    ...(model.pricing === null ? {} : { pricing: model.pricing }),
    ...(model.releaseDate === undefined ? {} : { releaseDate: model.releaseDate }),
    ...(model.deprecated === undefined ? {} : { deprecated: true as const }),
  };
}

const first = <T>(
  facts: readonly CatalogModel[],
  pick: (fact: CatalogModel) => T | undefined,
): T | undefined => {
  for (const fact of facts) {
    const value = pick(fact);
    if (value !== undefined) return value;
  }
  return undefined;
};

const PARAMETER_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"];

/** Every field takes the first source (in `facts` order) that supplies it. */
export function mergeFacts(id: string, facts: readonly CatalogModel[]): ProviderModelInfo {
  const maxOutputTokens = first(facts, (f) => f.maxOutputTokens) ?? null;
  const releaseDate = first(facts, (f) => f.releaseDate);

  // `reasoning: null` from a source is an answer ("no controls") and ends the cascade.
  const pieces: { efforts?: string[]; thinking?: ("on" | "off")[]; min?: number; max?: number } =
    {};
  for (const fact of facts) {
    if (fact.reasoning === null) break;
    const r = fact.reasoning;
    if (r === undefined) continue;
    if (pieces.efforts === undefined && r.efforts.length > 0) pieces.efforts = r.efforts;
    if (pieces.thinking === undefined && r.thinking.length > 0) pieces.thinking = r.thinking;
    if (pieces.min === undefined && r.budgetMin !== undefined) {
      pieces.min = r.budgetMin;
      if (r.budgetMax !== undefined) pieces.max = r.budgetMax;
    }
  }
  const max = pieces.max ?? maxOutputTokens;
  const budget =
    pieces.min !== undefined && max !== null && max >= pieces.min
      ? { min: pieces.min, max }
      : undefined;
  const said =
    pieces.efforts !== undefined || pieces.thinking !== undefined || budget !== undefined;
  // OpenRouter naming a reasoning parameter is the weakest source: it counts only when no source
  // (not even a "no controls" one) said anything, and the dialect then cuts the levels it cannot phrase.
  const parameter =
    said || facts.some((f) => f.reasoning === null)
      ? undefined
      : first(facts, (f) => f.reasoningParameter);
  const reasoning = said
    ? {
        efforts: pieces.efforts ?? [],
        thinking: pieces.thinking ?? [],
        ...(budget === undefined ? {} : { budget }),
      }
    : parameter === "levels"
      ? { efforts: [...PARAMETER_EFFORTS], thinking: [] }
      : parameter === "toggle"
        ? { efforts: [], thinking: ["on" as const, "off" as const] }
        : null;

  return {
    id,
    name: first(facts, (f) => f.name) ?? id,
    contextWindow: first(facts, (f) => f.contextWindow) ?? null,
    maxOutputTokens,
    tools: first(facts, (f) => f.tools) ?? null,
    vision: first(facts, (f) => f.vision) ?? null,
    reasoning,
    pricing: first(facts, (f) => f.pricing) ?? null,
    ...(releaseDate === undefined ? {} : { releaseDate }),
    ...(facts.some((f) => f.deprecated === true) ? { deprecated: true as const } : {}),
    source: "provider-list",
  };
}

/** The model that stands in when nothing listed or cached names one: id only, no facts. */
export const defaultModelInfo = (id: string): ProviderModelInfo => ({
  id,
  name: id,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  reasoning: null,
  pricing: null,
  source: "built-in",
});

/** Efforts a dialect can phrase: what a catalog offers, limited to the dialect's wire vocabulary. */
export const intersectEfforts = (
  efforts: readonly string[],
  vocabulary: readonly string[],
): string[] => efforts.filter((effort) => vocabulary.includes(effort));
