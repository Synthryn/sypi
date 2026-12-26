import { cleanBucket, dict, validId, type CatalogBucket, type CatalogData } from "./entry.ts";
import { object } from "../_shared/wire-values.ts";

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v !== "default")
    : [];

function wholeCatalog(data: CatalogData): CatalogData {
  if (Object.keys(data).length === 0) throw new Error("catalog has no models");
  return data;
}

/** models.dev: `{ provider: { models: { id: model } } }`. */
export function parseModelsDev(json: unknown): CatalogData {
  const top = object(json);
  if (top === undefined) throw new Error("models.dev: not an object");
  const data = dict<CatalogBucket>();
  for (const [key, provider] of Object.entries(top)) {
    const models = object(object(provider)?.["models"]);
    if (models === undefined || !validId(key)) continue;
    const bucket = cleanBucket(Object.entries(models), (m) => {
      const options = Array.isArray(m["reasoning_options"])
        ? m["reasoning_options"].map(object).filter((o) => o !== undefined)
        : [];
      const limit = object(m["limit"]);
      const cost = object(m["cost"]);
      const input = object(m["modalities"])?.["input"];
      return {
        name: m["name"],
        contextWindow: limit?.["context"],
        maxOutputTokens: limit?.["output"],
        tools: m["tool_call"],
        vision: Array.isArray(input) ? input.includes("image") : undefined,
        reasoning:
          m["reasoning"] === false
            ? null
            : m["reasoning"] === true
              ? {
                  efforts: strings(options.find((o) => o["type"] === "effort")?.["values"]),
                  thinking: options.some((o) => o["type"] === "toggle") ? ["on", "off"] : [],
                  budgetMin: options.find((o) => o["type"] === "budget_tokens")?.["min"],
                }
              : undefined,
        pricing: listedPrices(cost),
        releaseDate: m["release_date"],
        deprecated: m["status"] === "deprecated" ? true : undefined,
      };
    });
    if (bucket !== undefined) data[key] = bucket;
  }
  return wholeCatalog(data);
}

function rates(raw: Record<string, unknown> | undefined) {
  return {
    input: raw?.["input"],
    output: raw?.["output"],
    cacheRead: raw?.["cache_read"] ?? raw?.["cacheRead"],
    cacheWrite: raw?.["cache_write"] ?? raw?.["cacheWrite"],
  };
}

/** The `cost` object of models.dev and pi.dev; `context_over_200k` is the price of long prompts. */
function listedPrices(cost: Record<string, unknown> | undefined) {
  const long = object(cost?.["context_over_200k"]);
  return {
    ...rates(cost),
    ...(long === undefined ? {} : { above: { ...rates(long), tokens: 200_000 } }),
  };
}

/** pi.dev: `{ provider: { id: model } }`; `thinkingLevelMap` keys are the levels, a `null` value marks one unsupported. */
export function parsePiDev(json: unknown): CatalogData {
  const top = object(json);
  if (top === undefined) throw new Error("pi.dev: not an object");
  const data = dict<CatalogBucket>();
  for (const [key, models] of Object.entries(top)) {
    const entries = object(models);
    if (entries === undefined || !validId(key)) continue;
    const bucket = cleanBucket(Object.entries(entries), (m) => {
      const levels = object(m["thinkingLevelMap"]);
      const cost = object(m["cost"]);
      return {
        name: m["name"],
        contextWindow: m["contextWindow"],
        maxOutputTokens: m["maxTokens"],
        vision: Array.isArray(m["input"]) ? m["input"].includes("image") : undefined,
        reasoning:
          m["reasoning"] === false
            ? null
            : m["reasoning"] === true
              ? {
                  efforts: Object.entries(levels ?? {})
                    .filter(([level, wire]) => level !== "off" && wire !== null)
                    .map(([level]) => level),
                  thinking:
                    levels !== undefined && levels["off"] !== null && levels["off"] !== undefined
                      ? ["on", "off"]
                      : [],
                }
              : undefined,
        pricing: listedPrices(cost),
      };
    });
    if (bucket !== undefined) data[key] = bucket;
  }
  return wholeCatalog(data);
}

const toMillion = (value: unknown) =>
  typeof value === "string" || typeof value === "number"
    ? Number((Number(value) * 1e6).toPrecision(12))
    : undefined;

/** OpenRouter: `{ data: [{ id: "vendor/model", … }] }`, grouped by vendor with the prefix removed. */
export function parseOpenRouter(json: unknown): CatalogData {
  const list = object(json)?.["data"];
  if (!Array.isArray(list)) throw new Error("openrouter: no data array");
  const groups = new Map<string, [string, unknown][]>();
  for (const item of list) {
    const id = object(item)?.["id"];
    const slash = typeof id === "string" ? id.indexOf("/") : -1;
    if (typeof id !== "string" || slash < 1) continue;
    const vendor = id.slice(0, slash);
    const group = groups.get(vendor) ?? [];
    group.push([id.slice(slash + 1), item]);
    groups.set(vendor, group);
  }
  const data = dict<CatalogBucket>();
  for (const [vendor, entries] of groups) {
    if (!validId(vendor)) continue;
    const bucket = cleanBucket(entries, (m) => {
      const reasoning = object(m["reasoning"]);
      const pricing = object(m["pricing"]);
      const params = m["supported_parameters"];
      const input = object(m["architecture"])?.["input_modalities"];
      const created = typeof m["created"] === "number" ? new Date(m["created"] * 1000) : undefined;
      return {
        name: m["name"],
        contextWindow: m["context_length"],
        maxOutputTokens: object(m["top_provider"])?.["max_completion_tokens"],
        tools: Array.isArray(params) ? params.includes("tools") : undefined,
        vision: Array.isArray(input) ? input.includes("image") : undefined,
        reasoning:
          reasoning === undefined
            ? undefined
            : {
                efforts: strings(reasoning["supported_efforts"]),
                thinking: reasoning["mandatory"] === false ? ["on", "off"] : [],
              },
        // Only a hint: the merge uses it when no source says anything about reasoning.
        reasoningParameter:
          reasoning !== undefined || !Array.isArray(params)
            ? undefined
            : params.includes("reasoning")
              ? "levels"
              : params.includes("include_reasoning")
                ? "toggle"
                : undefined,
        pricing: {
          input: toMillion(pricing?.["prompt"]),
          output: toMillion(pricing?.["completion"]),
        },
        releaseDate:
          created !== undefined && Number.isFinite(created.getTime())
            ? created.toISOString().slice(0, 10)
            : undefined,
      };
    });
    if (bucket !== undefined) data[vendor] = bucket;
  }
  return wholeCatalog(data);
}
