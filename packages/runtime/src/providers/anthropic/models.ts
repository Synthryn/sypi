import { reasoningLevels, type ProviderModelInfo } from "../_shared/model-info.ts";
import { finiteNumber, record } from "../_shared/limit-windows.ts";
import { anthropicSubscription } from "./subscription.ts";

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
    reasoning: reasoningLevels("messages", id),
    pricing: null,
    source: "provider-list",
    ...extra,
  };
}

/** Models the plan lists; effort and thinking levels come from the shared model-control table. */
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

/** Offered when the plan's listing is unreachable; labelled `built-in`, never an entitlement claim. */
export const ANTHROPIC_BUILT_IN_MODELS: readonly ProviderModelInfo[] = [
  info("claude-opus-4-6", "Claude Opus 4.6", { source: "built-in" }),
  info("claude-sonnet-4-6", "Claude Sonnet 4.6", { source: "built-in" }),
  info("claude-opus-4-5", "Claude Opus 4.5", { source: "built-in" }),
  info("claude-sonnet-4-5", "Claude Sonnet 4.5", { source: "built-in" }),
  info("claude-haiku-4-5", "Claude Haiku 4.5", { source: "built-in" }),
];
