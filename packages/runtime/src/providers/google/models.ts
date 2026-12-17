import { finiteNumber, record } from "../_shared/limit-windows.ts";
import { pricingOf } from "../_shared/openai-models.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";

/** Gemini models that can generate content; the listing also carries embedding and image-only models. */
export function parseGeminiModels(json: unknown): ProviderModelInfo[] | undefined {
  const data = record(json)?.["models"];
  if (!Array.isArray(data)) return undefined;
  const models: ProviderModelInfo[] = [];
  for (const item of data) {
    const entry = record(item);
    const name = entry?.["name"];
    const methods = entry?.["supportedGenerationMethods"];
    if (
      !entry ||
      typeof name !== "string" ||
      !Array.isArray(methods) ||
      !methods.includes("generateContent")
    )
      continue;
    const id = name.replace(/^models\//u, "");
    if (!/^[\x21-\x7e]{1,128}$/u.test(id)) continue;
    const display = entry["displayName"];
    // `thinking` is the listing's own flag; `capabilities` is what a gateway in front of Gemini states.
    const stated = record(entry["capabilities"]);
    const tools = stated?.["tools"];
    const vision = stated?.["vision"];
    models.push({
      id,
      name: typeof display === "string" && display.trim() ? display.trim().slice(0, 80) : id,
      contextWindow: finiteNumber(entry["inputTokenLimit"]),
      maxOutputTokens: finiteNumber(entry["outputTokenLimit"]),
      tools: typeof tools === "boolean" ? tools : null,
      vision: typeof vision === "boolean" ? vision : null,
      reasoning: entry["thinking"] === true ? { efforts: [], thinking: ["on", "off"] } : null,
      pricing: pricingOf(entry["pricing"]),
      source: "provider-list",
    });
  }
  return models;
}
