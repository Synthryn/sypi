import type { ModelReasoning } from "../../../../protocol/src/model-controls.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";
import { pricingOf } from "../_shared/openai-models.ts";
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

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

function supported(value: unknown): boolean {
  return record(value)?.["supported"] === true;
}

/** Effort levels and thinking switches the listing reports for one model. */
function reasoning(capabilities: Record<string, unknown> | undefined): ModelReasoning | null {
  const effort = record(capabilities?.["effort"]);
  const thinking = record(capabilities?.["thinking"]);
  const types = record(thinking?.["types"]);
  const efforts = supported(effort) ? EFFORTS.filter((level) => supported(effort?.[level])) : [];
  const on =
    supported(thinking) && (supported(types?.["adaptive"]) || supported(types?.["enabled"]));
  const toggle: ("on" | "off")[] = on
    ? supported(types?.["disabled"])
      ? ["on", "off"]
      : ["on"]
    : [];
  return efforts.length || toggle.length ? { efforts, thinking: toggle } : null;
}

/** RFC 3339 date part, unless the listing uses its epoch placeholder for an unknown date. */
function releaseDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/u.test(value)) return undefined;
  const day = value.slice(0, 10);
  return day > "1970-01-01" ? day : undefined;
}

/** Models the plan lists, with the effort, thinking and lifecycle details the listing reports. */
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
    const released = releaseDate(entry["created_at"]);
    models.push(
      info(id, typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : id, {
        contextWindow: finiteNumber(entry["max_input_tokens"]),
        maxOutputTokens: finiteNumber(entry["max_tokens"]),
        vision: typeof vision === "boolean" ? vision : null,
        reasoning: reasoning(capabilities),
        pricing: pricingOf(entry["pricing"]),
        ...(released === undefined ? {} : { releaseDate: released }),
        ...(entry["lifecycle"] === "deprecated" ? { deprecated: true as const } : {}),
      }),
    );
  }
  return models;
}
