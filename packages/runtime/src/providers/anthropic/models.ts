import type { ProviderModelInfo } from "../_shared/model-info.ts";
import { finiteNumber, record } from "../_shared/limit-windows.ts";
import { anthropicSubscription } from "./subscription.ts";

/** The plan's starting model; the catalogs know Anthropic under its own id. */
export const ANTHROPIC_PLAN_MODEL = {
  defaultModel: "claude-opus-4-6",
  catalogs: { openrouter: "anthropic" },
} as const;

const MODELS_URL = "https://api.anthropic.com/v1/models?limit=1000";

export function anthropicModelsRequest(accessToken: string): {
  url: string;
  headers: Record<string, string>;
} {
  return {
    url: MODELS_URL,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${accessToken}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": anthropicSubscription.headers["anthropic-beta"],
      "user-agent": anthropicSubscription.headers["user-agent"],
    },
  };
}

function info(id: string, name: string, extra: Partial<ProviderModelInfo>): ProviderModelInfo {
  return {
    id,
    name,
    contextWindow: null,
    maxOutputTokens: null,
    tools: true,
    vision: null,
    reasoning: null,
    pricing: null,
    source: "provider-list",
    ...extra,
  };
}

/** Models the plan lists; effort and thinking levels come from the catalogs. */
export function parseAnthropicModels(json: unknown): ProviderModelInfo[] | undefined {
  const data = record(json)?.["data"];
  if (!Array.isArray(data)) return undefined;
  const models: ProviderModelInfo[] = [];
  for (const item of data) {
    const entry = record(item);
    const id = entry?.["id"];
    if (!entry || typeof id !== "string" || !/^[\x21-\x7e]{1,128}$/u.test(id)) continue;
    const name = entry["display_name"];
    const capabilities = record(entry["capabilities"]);
    const vision = record(capabilities?.["image_input"])?.["supported"];
    models.push(
      info(id, typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : id, {
        contextWindow: finiteNumber(entry["max_input_tokens"]),
        maxOutputTokens: finiteNumber(entry["max_tokens"]),
        vision: typeof vision === "boolean" ? vision : null,
      }),
    );
  }
  return models;
}
