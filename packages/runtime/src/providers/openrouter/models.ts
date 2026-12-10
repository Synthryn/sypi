import { finiteNumber, record } from "../_shared/limit-windows.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";
import { ProviderProbeError } from "../_shared/probe.ts";
import { OPENROUTER_EFFORTS } from "../../../../protocol/src/model-controls.ts";

const MODELS_URL = "https://openrouter.ai/api/v1/models";

/** The full listing runs near a megabyte and grows with every model the router adds. */
const MODELS_MAX_BYTES = 16 * 1024 * 1024;

export function openrouterModelsRequest(apiKey: string): {
  url: string;
  headers: Record<string, string>;
  maxBytes: number;
} {
  return {
    url: MODELS_URL,
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
    maxBytes: MODELS_MAX_BYTES,
  };
}

const builtIn = (id: string, name: string): ProviderModelInfo => ({
  id,
  name,
  contextWindow: null,
  maxOutputTokens: null,
  tools: true,
  vision: null,
  reasoning: { efforts: OPENROUTER_EFFORTS, thinking: [] },
  pricing: null,
  source: "built-in",
});

/** What the picker offers while the router's listing cannot be fetched. */
export const OPENROUTER_BUILT_IN_MODELS: readonly ProviderModelInfo[] = [
  builtIn("anthropic/claude-sonnet-4.5", "Anthropic: Claude Sonnet 4.5"),
  builtIn("anthropic/claude-opus-4.5", "Anthropic: Claude Opus 4.5"),
  builtIn("anthropic/claude-haiku-4.5", "Anthropic: Claude Haiku 4.5"),
  builtIn("openai/gpt-5.2", "OpenAI: GPT-5.2"),
  builtIn("openai/gpt-5-mini", "OpenAI: GPT-5 Mini"),
  builtIn("google/gemini-3.8-flash", "Google: Gemini 3.8 Flash"),
  builtIn("deepseek/deepseek-v4.1-flash", "DeepSeek: DeepSeek V4.1 Flash"),
  builtIn("z-ai/glm-5.4", "Z.ai: GLM 5.4"),
];

const LISTING_TTL_MS = 10 * 60 * 1000;
/** Failures that are the person's to fix; anything else falls back to a listing they can use. */
const SURFACED_FAILURES: readonly string[] = [
  "auth",
  "forbidden",
  "cancelled",
  "rate-limit",
  "payment",
];

/** The router's last listing per account: a megabyte is not refetched each time a picker opens. */
export class OpenRouterListings {
  private readonly listings = new Map<string, { at: number; models: ProviderModelInfo[] }>();

  async models(
    accountId: string,
    load: () => Promise<ProviderModelInfo[]>,
  ): Promise<ProviderModelInfo[]> {
    const cached = this.listings.get(accountId);
    if (cached !== undefined && Date.now() - cached.at < LISTING_TTL_MS) return [...cached.models];
    try {
      const models = await load();
      this.listings.set(accountId, { at: Date.now(), models: [...models] });
      return models;
    } catch (error) {
      if (!(error instanceof ProviderProbeError) || SURFACED_FAILURES.includes(error.kind))
        throw error;
      return [...(cached?.models ?? OPENROUTER_BUILT_IN_MODELS)];
    }
  }
}

function perMillion(value: unknown): number | null {
  const price = finiteNumber(value);
  return price === null || price < 0 ? null : Math.round(price * 1e6 * 1e4) / 1e4;
}

/**
 * Catalog with capabilities. Tool support and vision come from the listing's own
 * `supported_parameters` and input modalities; a model that takes `reasoning` (or its
 * `include_reasoning`/`reasoning_effort` forms) offers the router's effort levels.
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
      reasoning: ["reasoning", "include_reasoning", "reasoning_effort"].some((parameter) =>
        parameters?.includes(parameter),
      )
        ? { efforts: OPENROUTER_EFFORTS, thinking: [] }
        : null,
      pricing: input === null || output === null ? null : { input, output },
      source: "provider-list",
    });
  }
  return models;
}
