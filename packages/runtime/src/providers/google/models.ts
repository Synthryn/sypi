import { finiteNumber, record } from "../_shared/limit-windows.ts";
import { reasoningLevels, type ProviderModelInfo } from "../_shared/model-info.ts";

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
    models.push({
      id,
      name: typeof display === "string" && display.trim() ? display.trim().slice(0, 80) : id,
      contextWindow: finiteNumber(entry["inputTokenLimit"]),
      maxOutputTokens: finiteNumber(entry["outputTokenLimit"]),
      tools: null,
      vision: null,
      reasoning: reasoningLevels("generate-content", id),
      pricing: null,
      source: "provider-list",
    });
  }
  return models;
}
