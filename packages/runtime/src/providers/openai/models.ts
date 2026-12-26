import { finiteNumber } from "../_shared/limit-windows.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";
import { openaiSubscription } from "./subscription.ts";
import { object } from "../_shared/wire-values.ts";

/** The plan's model listing requires a client version; this is the version SyPi identifies as. */
const CODEX_CLIENT_VERSION = "1.0.0";
export const CODEX_PLAN_MODEL = {
  defaultModel: "gpt-6.2-sol",
  catalogs: { "models.dev": "openai", "pi.dev": "openai-codex", openrouter: "openai" },
} as const;

const MODELS_URL = "https://chatgpt.com/backend-api/codex/models";

export function codexModelsRequest(
  accessToken: string,
  chatgptAccountId: string,
): { url: string; headers: Record<string, string> } {
  return {
    url: `${MODELS_URL}?client_version=${CODEX_CLIENT_VERSION}`,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${accessToken}`,
      [openaiSubscription.accountHeader]: chatgptAccountId,
      originator: openaiSubscription.headers.originator,
    },
  };
}

/** Entitled models for the signed-in plan; hidden entries are not offered. */
export function parseCodexModels(json: unknown): ProviderModelInfo[] | undefined {
  const raw = object(json);
  const entries = raw?.["models"] ?? raw?.["data"];
  if (!Array.isArray(entries)) return undefined;
  const models: ProviderModelInfo[] = [];
  for (const item of entries) {
    const entry = object(item);
    const id = entry?.["slug"] ?? entry?.["id"];
    if (!entry || typeof id !== "string" || !/^[\x21-\x7e]{1,128}$/u.test(id)) continue;
    if (entry["visibility"] === "hide" || entry["visibility"] === "none") continue;
    const levels = Array.isArray(entry["supported_reasoning_levels"])
      ? entry["supported_reasoning_levels"].flatMap((level) => {
          const effort = typeof level === "string" ? level : object(level)?.["effort"];
          return typeof effort === "string" && /^[a-z]{3,10}$/u.test(effort) ? [effort] : [];
        })
      : [];
    const modalities = entry["input_modalities"];
    const name = entry["display_name"];
    models.push({
      id,
      name: typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : id,
      contextWindow: finiteNumber(entry["context_window"]),
      maxOutputTokens: null,
      tools: true,
      vision: Array.isArray(modalities) ? modalities.includes("image") : null,
      reasoning: levels.length > 0 ? { efforts: levels, thinking: [] } : null,
      pricing: null,
      source: "provider-list",
    });
  }
  return models;
}
