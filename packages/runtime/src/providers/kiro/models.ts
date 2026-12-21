/**
 * Kiro model discovery: `ListAvailableModels` (following `nextToken`) mapped to SyPi's model
 * info. The roster is whatever the account's service answers; nothing is bundled.
 */
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type { ProviderModelInfo } from "../_shared/model-info.ts";
import {
  KiroError,
  LIST_MODELS_BODY,
  kiroListModelsPage,
  resolveKiroApiKeyRegion,
} from "./endpoint.ts";
import type { KiroThinkingControl } from "./request.ts";

export interface KiroModel extends ProviderModelInfo {
  /** Present when the model takes a thinking effort; feed it to the request builder. */
  readonly thinkingControl?: KiroThinkingControl;
}

const ANTHROPIC_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const GPT_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
const MAX_PAGES = 100;

const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

/** `schema.properties[k0].properties[k1]…`, or undefined when any step is missing. */
function schemaAt(schema: unknown, ...keys: string[]): Record<string, unknown> | undefined {
  let node = schema;
  for (const key of keys) {
    node = isRecord(node) && isRecord(node["properties"]) ? node["properties"][key] : undefined;
  }
  return isRecord(node) ? node : undefined;
}

function enumOf(schema: Record<string, unknown> | undefined): string[] {
  const values = schema?.["enum"];
  return Array.isArray(values) ? values.filter((value) => typeof value === "string") : [];
}

interface Thinking {
  readonly control: KiroThinkingControl;
  readonly efforts: readonly string[];
  readonly maxTokens?: number;
}

function mapThinking(schema: unknown): Thinking | undefined {
  const effort = schemaAt(schema, "output_config", "effort");
  const types = enumOf(schemaAt(schema, "thinking", "type"));
  if (types.includes("adaptive") && effort) {
    const advertised = enumOf(effort);
    const efforts = ANTHROPIC_EFFORTS.filter((level) => advertised.includes(level));
    if (efforts.length === 0) return undefined;
    const max = schemaAt(schema, "max_tokens")?.["maximum"];
    return {
      control: { mode: "adaptive", suppressWhenOff: types.includes("disabled") },
      efforts,
      ...(positive(max) ? { maxTokens: max } : {}),
    };
  }
  const reasoning = schemaAt(schema, "reasoning", "effort");
  if (!reasoning) return undefined;
  const advertised = enumOf(reasoning);
  const efforts = GPT_EFFORTS.filter((level) => advertised.includes(level));
  if (efforts.length === 0) return undefined;
  return {
    control: { mode: "effort", suppressWhenOff: advertised.includes("none") },
    efforts,
  };
}

function mapModel(raw: unknown): KiroModel | undefined {
  if (!isRecord(raw)) return undefined;
  const id = raw["modelId"];
  const limits = raw["tokenLimits"];
  if (typeof id !== "string" || !id || !isRecord(limits)) return undefined;
  if (!positive(limits["maxInputTokens"]) || !positive(limits["maxOutputTokens"])) return undefined;
  const thinking = mapThinking(raw["additionalModelRequestFieldsSchema"]);
  const name = raw["modelName"];
  const inputs = raw["supportedInputTypes"];
  return {
    id,
    name: typeof name === "string" && name ? name : id,
    contextWindow: limits["maxInputTokens"],
    maxOutputTokens: thinking?.maxTokens ?? limits["maxOutputTokens"],
    tools: true,
    vision: Array.isArray(inputs) ? inputs.includes("IMAGE") : null,
    reasoning: thinking
      ? {
          efforts: thinking.efforts,
          thinking: thinking.control.suppressWhenOff ? ["on", "off"] : ["on"],
        }
      : null,
    pricing: null,
    source: "provider-list",
    ...(thinking ? { thinkingControl: thinking.control } : {}),
  };
}

export interface KiroModelListing {
  readonly region: string;
  readonly models: readonly KiroModel[];
}

/**
 * The account's models. An API key with no pinned region resolves its region first (see
 * `resolveKiroApiKeyRegion`); a profile-bound login passes `profileArn` and its `region`.
 */
export async function listKiroModels(input: {
  readonly token: string;
  readonly region?: string | undefined;
  readonly profileArn?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetcher: typeof fetch;
  readonly signal?: AbortSignal | undefined;
}): Promise<KiroModelListing> {
  let region = input.region;
  let page: Record<string, unknown> | undefined;
  if (!region) {
    ({ region, firstPage: page } = await resolveKiroApiKeyRegion({
      token: input.token,
      fetcher: input.fetcher,
      ...(input.env ? { env: input.env } : {}),
      signal: input.signal,
    }));
  }
  const body = {
    ...LIST_MODELS_BODY,
    ...(input.profileArn ? { profileArn: input.profileArn } : {}),
  };
  const models = new Map<string, KiroModel>();
  const tokens = new Set<string>();
  let nextToken: string | undefined;
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    page ??= await kiroListModelsPage({
      region,
      token: input.token,
      body: nextToken ? { ...body, nextToken } : body,
      fetcher: input.fetcher,
      signal: input.signal,
    });
    for (const raw of Array.isArray(page["models"]) ? page["models"] : []) {
      const model = mapModel(raw);
      if (model && !models.has(model.id)) models.set(model.id, model);
    }
    const token = page["nextToken"];
    if (typeof token !== "string" || !token || tokens.has(token))
      return { region, models: [...models.values()] };
    tokens.add(token);
    nextToken = token;
    page = undefined;
  }
  throw new KiroError("request", "Kiro ListAvailableModels paged without end");
}
