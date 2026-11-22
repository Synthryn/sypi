import type { ChatCompletionsOptions } from "../_dialects/chat-completions-request.ts";
import type { ProviderModelInfo } from "./model-info.ts";
import { parseOpenAiCompatibleModels } from "./openai-models.ts";
import { ProviderProbeError, probeJson } from "./probe.ts";

/** `offline-tested`: request/stream/error shapes are checked against fixtures, never a live host. */
export type RouteStatus = "offline-tested" | "live-verified";

/**
 * One hosted or local provider speaking OpenAI-style Chat Completions. The route itself (request
 * shape, streamed parsing, error classes, cancellation) lives in the shared dialect and is selected
 * by `options.service`; the descriptor carries what differs per host.
 */
export interface ChatProviderDescriptor {
  /** Registry id; also the credential store's provider id. */
  readonly id: string;
  readonly label: string;
  /** `responses` hosts are described here but served by the Responses dialect, not this one. */
  readonly wire: "chat-completions" | "responses";
  /** Chat endpoint the dialect posts to (for responses hosts: the API base). */
  readonly endpoint: string;
  /** Answer shape the dialect reads: a server-sent stream or one JSON document. */
  readonly transport: "sse" | "json";
  /** Dialect options a new account starts with; null when the account must supply settings. */
  readonly options: ChatCompletionsOptions | null;
  /** Settings the account has to provide when `options` is null. */
  readonly requires: readonly string[];
  /** Model listing endpoint; null when the host has none. */
  readonly modelsUrl: string | null;
  readonly parseModels: (json: unknown) => ProviderModelInfo[] | undefined;
  readonly auth: {
    /** Environment variables tried in order. */
    readonly envKeys: readonly string[];
    /** `none`: the route never sends a credential; `optional`: a loopback server that may be keyed. */
    readonly key: "required" | "none" | "optional";
  };
  /** Built-in defaults, used when no live listing is available. */
  readonly models: readonly ProviderModelInfo[];
  /** Whether the dialect may send function tools to this host. */
  readonly tools: boolean;
  readonly status: RouteStatus;
  /** Plain-language dialect quirks for this host. */
  readonly quirks: readonly string[];
}

export function builtInModel(
  id: string,
  extra: Partial<Omit<ProviderModelInfo, "id" | "source">> = {},
): ProviderModelInfo {
  return {
    name: id,
    contextWindow: null,
    maxOutputTokens: null,
    tools: true,
    vision: null,
    reasoning: null,
    pricing: null,
    ...extra,
    id,
    source: "built-in",
  };
}

/** Reasoning ladder for models that take an effort level. */
export const effortLadder = (...efforts: string[]): ProviderModelInfo["reasoning"] => ({
  efforts,
  thinking: [],
});

export function modelsRequest(
  descriptor: ChatProviderDescriptor,
  apiKey: string,
  extraHeaders: Record<string, string> = {},
): { url: string; headers: Record<string, string> } | undefined {
  if (descriptor.modelsUrl === null) return undefined;
  return {
    url: descriptor.modelsUrl,
    headers: {
      accept: "application/json",
      ...(descriptor.auth.key === "none" || apiKey === ""
        ? {}
        : { authorization: `Bearer ${apiKey}` }),
      ...extraHeaders,
    },
  };
}

/**
 * Live listing, falling back to the built-in defaults when the host has no listing or it is
 * unreachable or malformed. A rejected credential is not hidden: it propagates.
 */
export async function listChatProviderModels(
  descriptor: ChatProviderDescriptor,
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
  extraHeaders?: Record<string, string>,
): Promise<readonly ProviderModelInfo[]> {
  const request = modelsRequest(descriptor, apiKey, extraHeaders);
  if (request === undefined) return descriptor.models;
  try {
    const { json } = await probeJson(fetcher, request.url, { headers: request.headers, signal });
    const listed = descriptor.parseModels(json);
    return listed === undefined || listed.length === 0 ? descriptor.models : listed;
  } catch (error) {
    if (
      error instanceof ProviderProbeError &&
      (error.kind === "auth" || error.kind === "forbidden" || error.kind === "cancelled")
    )
      throw error;
    return descriptor.models;
  }
}

type DescriptorInput = Pick<
  ChatProviderDescriptor,
  "id" | "label" | "endpoint" | "options" | "auth" | "models"
> &
  Partial<
    Pick<
      ChatProviderDescriptor,
      "wire" | "transport" | "requires" | "modelsUrl" | "parseModels" | "tools" | "quirks"
    >
  >;

/** Fills the common case: a streamed chat route with the generic OpenAI-style listing parser. */
export function defineChatProvider(input: DescriptorInput): ChatProviderDescriptor {
  return {
    wire: "chat-completions",
    transport: "sse",
    requires: [],
    modelsUrl: null,
    parseModels: parseOpenAiCompatibleModels,
    tools: true,
    quirks: [],
    ...input,
    status: "offline-tested",
  };
}
