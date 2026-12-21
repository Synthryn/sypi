import { record } from "../_shared/limit-windows.ts";
import { cleanBucket, dict, validId, type CatalogBucket, type CatalogData } from "./entry.ts";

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
  const top = record(json);
  if (top === undefined) throw new Error("models.dev: not an object");
  const data = dict<CatalogBucket>();
  for (const [key, provider] of Object.entries(top)) {
    const models = record(record(provider)?.["models"]);
    if (models === undefined || !validId(key)) continue;
    const bucket = cleanBucket(Object.entries(models), (m) => {
      const options = Array.isArray(m["reasoning_options"])
        ? m["reasoning_options"].map(record).filter((o) => o !== undefined)
        : [];
      const limit = record(m["limit"]);
      const cost = record(m["cost"]);
      const input = record(m["modalities"])?.["input"];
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
        pricing: {
          input: cost?.["input"],
          output: cost?.["output"],
          cacheRead: cost?.["cache_read"],
        },
        releaseDate: m["release_date"],
        deprecated: m["status"] === "deprecated" ? true : undefined,
      };
    });
    if (bucket !== undefined) data[key] = bucket;
  }
  return wholeCatalog(data);
}

/** pi.dev: `{ provider: { id: model } }`; `thinkingLevelMap` keys are the levels, a `null` value marks one unsupported. */
export function parsePiDev(json: unknown): CatalogData {
  const top = record(json);
  if (top === undefined) throw new Error("pi.dev: not an object");
  const data = dict<CatalogBucket>();
  for (const [key, models] of Object.entries(top)) {
    const entries = record(models);
    if (entries === undefined || !validId(key)) continue;
    const bucket = cleanBucket(Object.entries(entries), (m) => {
      const levels = record(m["thinkingLevelMap"]);
      const cost = record(m["cost"]);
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
        pricing: {
          input: cost?.["input"],
          output: cost?.["output"],
          cacheRead: cost?.["cache_read"],
        },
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
  const list = record(json)?.["data"];
  if (!Array.isArray(list)) throw new Error("openrouter: no data array");
  const groups = new Map<string, [string, unknown][]>();
  for (const item of list) {
    const id = record(item)?.["id"];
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
      const reasoning = record(m["reasoning"]);
      const pricing = record(m["pricing"]);
      const params = m["supported_parameters"];
      const input = record(m["architecture"])?.["input_modalities"];
      const created = typeof m["created"] === "number" ? new Date(m["created"] * 1000) : undefined;
      return {
        name: m["name"],
        contextWindow: m["context_length"],
        maxOutputTokens: record(m["top_provider"])?.["max_completion_tokens"],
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
