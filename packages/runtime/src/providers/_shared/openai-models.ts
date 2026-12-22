import { finiteNumber } from "./limit-windows.ts";
import type { ProviderModelInfo } from "./model-info.ts";
import { object } from "./wire-values.ts";

const MODEL_ID = /^[\x21-\x7e]{1,160}$/u;
/** Listing `type` values that are not chat models (embeddings, images, speech, ...). */
const CHAT_TYPES: Record<string, true> = { chat: true, language: true, text: true };

function first<T>(...values: (T | null)[]): T | null {
  return values.find((value) => value !== null) ?? null;
}

function perMillion(value: unknown): number | null {
  const price = finiteNumber(typeof value === "string" ? Number(value) : value);
  return price === null || price < 0 ? null : Math.round(price * 1e6 * 1e4) / 1e4;
}

export function pricingOf(value: unknown): ProviderModelInfo["pricing"] {
  const pricing = object(value);
  // Per-token strings (`prompt`/`completion`) versus per-million numbers (`input`/`output`).
  const perToken = perMillion(pricing?.["prompt"]);
  const perTokenOut = perMillion(pricing?.["completion"]);
  if (perToken !== null && perTokenOut !== null) return { input: perToken, output: perTokenOut };
  const input = finiteNumber(pricing?.["input"]);
  const output = finiteNumber(pricing?.["output"]);
  return input === null || output === null || input < 0 || output < 0 ? null : { input, output };
}

function acceptsImages(entry: Record<string, unknown>): boolean | null {
  const modalities =
    object(entry["architecture"])?.["input_modalities"] ??
    entry["input_modalities"] ??
    object(entry["modalities"])?.["input"];
  if (Array.isArray(modalities)) return modalities.includes("image");
  const capabilities = object(entry["capabilities"]);
  for (const flag of [capabilities?.["vision"], entry["supports_image_input"]])
    if (typeof flag === "boolean") return flag;
  return null;
}

/**
 * Models from an OpenAI-style listing: `{data: [...]}` or a bare array. Capabilities are read only
 * when the host states them (OpenRouter-style `supported_parameters`, `architecture` modalities,
 * Hugging Face's per-upstream `providers`, Wafer's `wafer` envelope); everything else stays null
 * rather than guessed.
 */
export function parseOpenAiCompatibleModels(json: unknown): ProviderModelInfo[] | undefined {
  const entries = Array.isArray(json) ? json : object(json)?.["data"];
  if (!Array.isArray(entries)) return undefined;
  const models: ProviderModelInfo[] = [];
  for (const item of entries) {
    const entry = object(item);
    const id = entry?.["id"];
    if (!entry || typeof id !== "string" || !MODEL_ID.test(id)) continue;
    const type = entry["type"];
    if (typeof type === "string" && !Object.hasOwn(CHAT_TYPES, type)) continue;
    const upstream = Array.isArray(entry["providers"]) ? entry["providers"].map(object) : [];
    const wafer = object(entry["wafer"]);
    const parameters = Array.isArray(entry["supported_parameters"])
      ? entry["supported_parameters"]
      : undefined;
    const stated = object(entry["capabilities"]);
    const efforts = stated?.["reasoning"];
    const toolFlag = [
      entry["supports_tools"],
      stated?.["tools"],
      ...upstream.map((u) => u?.["supports_tools"]),
    ].find((flag) => typeof flag === "boolean");
    const name = entry["display_name"] ?? entry["name"];
    models.push({
      id,
      name: typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : id,
      contextWindow: first(
        finiteNumber(entry["context_length"]),
        finiteNumber(entry["context_window"]),
        finiteNumber(entry["max_context_length"]),
        finiteNumber(entry["max_model_len"]),
        finiteNumber(wafer?.["context_length"]),
        ...upstream.map((u) => finiteNumber(u?.["context_length"])),
      ),
      maxOutputTokens: first(
        finiteNumber(entry["max_output_tokens"]),
        finiteNumber(entry["max_completion_tokens"]),
        finiteNumber(object(entry["top_provider"])?.["max_completion_tokens"]),
      ),
      tools: parameters === undefined ? (toolFlag ?? null) : parameters.includes("tools"),
      vision: acceptsImages(entry),
      reasoning: Array.isArray(efforts)
        ? { efforts: efforts.filter((effort) => typeof effort === "string"), thinking: [] }
        : parameters?.includes("reasoning") || parameters?.includes("reasoning_effort")
          ? { efforts: [], thinking: [] }
          : null,
      pricing: pricingOf(entry["pricing"] ?? upstream[0]?.["pricing"]),
      source: "provider-list",
    });
  }
  return models;
}

/** Fireworks lists `{models: [{name: "accounts/<owner>/models/<id>", contextLength, ...}]}`. */
export function parseFireworksModels(json: unknown): ProviderModelInfo[] | undefined {
  const entries = object(json)?.["models"];
  if (!Array.isArray(entries)) return undefined;
  const models: ProviderModelInfo[] = [];
  for (const item of entries) {
    const entry = object(item);
    const id = entry?.["name"];
    if (!entry || typeof id !== "string" || !MODEL_ID.test(id)) continue;
    const display = entry["displayName"];
    const tools = entry["supportsTools"];
    const vision = entry["supportsImageInput"];
    models.push({
      id,
      name: typeof display === "string" && display.trim() ? display.trim().slice(0, 80) : id,
      contextWindow: finiteNumber(entry["contextLength"]),
      maxOutputTokens: null,
      tools: typeof tools === "boolean" ? tools : null,
      vision: typeof vision === "boolean" ? vision : null,
      reasoning: null,
      pricing: null,
      source: "provider-list",
    });
  }
  return models;
}
