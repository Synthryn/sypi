import { finiteNumber, record } from "../_shared/limit-windows.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";

const MODELS_URL = "https://openrouter.ai/api/v1/models";

export function openrouterModelsRequest(apiKey: string): {
  url: string;
  headers: Record<string, string>;
} {
  return {
    url: MODELS_URL,
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
  };
}

function perMillion(value: unknown): number | null {
  const price = finiteNumber(value);
  return price === null || price < 0 ? null : Math.round(price * 1e6 * 1e4) / 1e4;
}

/**
 * Catalog with capabilities. Tool support and vision come from the listing's own
 * `supported_parameters` and input modalities; a model that reasons but whose effort the
 * adapter cannot send reports an empty `reasoning` (no controls), not invented levels.
 * Router aliases (`openrouter/...`) and `:online` variants are skipped because the adapter
 * refuses them.
 */
export function parseOpenRouterModels(json: unknown): ProviderModelInfo[] | undefined {
  const data = record(json)?.["data"];
  if (!Array.isArray(data)) return undefined;
  const models: ProviderModelInfo[] = [];
  for (const item of data) {
    const entry = record(item);
    const id = entry?.["id"];
    if (
      !entry ||
      typeof id !== "string" ||
      !/^[\x21-\x7e]{1,128}$/u.test(id) ||
      id.startsWith("openrouter/") ||
      id.endsWith(":online")
    )
      continue;
    const parameters = Array.isArray(entry["supported_parameters"])
      ? entry["supported_parameters"]
      : undefined;
    const modalities = record(entry["architecture"])?.["input_modalities"];
    const pricing = record(entry["pricing"]);
    const input = perMillion(pricing?.["prompt"]);
    const output = perMillion(pricing?.["completion"]);
    const name = entry["name"];
    models.push({
      id,
      name: typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : id,
      contextWindow: finiteNumber(entry["context_length"]),
      maxOutputTokens: finiteNumber(record(entry["top_provider"])?.["max_completion_tokens"]),
      tools: parameters === undefined ? null : parameters.includes("tools"),
      vision: Array.isArray(modalities) ? modalities.includes("image") : null,
      reasoning: parameters?.includes("reasoning") ? { efforts: [], thinking: [] } : null,
      pricing: input === null || output === null ? null : { input, output },
      source: "provider-list",
    });
  }
  return models;
}
