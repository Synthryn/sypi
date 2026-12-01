import type { ChatCompletionsOptions } from "../_dialects/chat-completions-request.ts";
import type { ProviderModelInfo } from "./model-info.ts";
import { parseOpenAiCompatibleModels } from "./openai-models.ts";
import { ProviderProbeError, probeJson } from "./probe.ts";

/** `offline-tested`: request/stream/error shapes are checked against fixtures, never a live host. */
export type RouteStatus = "offline-tested" | "live-verified";

/** How a host also offers a subscription sign-in: a device code, a browser code, or browser polling. */
export type LoginMethod = "device-code" | "browser-code" | "browser-poll";

/** Where a host expects the API key: a bearer token or a named header. */
export type KeyHeader = "bearer" | "x-api-key" | "api-key" | "x-goog-api-key";

/** What every provider family shares: credentials, the model listing and its built-in fallback. */
export interface ModelListing {
  /** Model listing endpoint; null when the host has none. */
  readonly modelsUrl: string | null;
  readonly parseModels: (json: unknown) => ProviderModelInfo[] | undefined;
  /** Constant headers the listing needs besides the key (an API version, say). */
  readonly modelsHeaders?: Readonly<Record<string, string>>;
  readonly auth: {
    /** Environment variables tried in order. */
    readonly envKeys: readonly string[];
    /**
     * `none`: the route never sends a credential; `optional`: a loopback server that may be keyed;
     * `cloud`: a cloud credential (service account, role) instead of a pasted key; `login`: only a
     * browser sign-in yields a credential, there is no key to paste.
     */
    readonly key: "required" | "none" | "optional" | "cloud" | "login";
    /** Header the listing carries the key in; a bearer token when omitted. */
    readonly header?: KeyHeader;
  };
  /** Built-in defaults, used when no live listing is available. */
  readonly models: readonly ProviderModelInfo[];
}

/**
 * One hosted or local provider speaking OpenAI-style Chat Completions. The route itself (request
 * shape, streamed parsing, error classes, cancellation) lives in the shared dialect and is selected
 * by `options.service`; the descriptor carries what differs per host.
 */
export interface ChatProviderDescriptor extends ModelListing {
  /** Registry id; also the credential store's provider id. */
  readonly id: string;
  readonly label: string;
  /** Chat endpoint the dialect posts to. */
  readonly endpoint: string;
  /** Answer shape the dialect reads: a server-sent stream or one JSON document. */
  readonly transport: "sse" | "json";
  /** Dialect options a new account starts with; null when the account must supply settings. */
  readonly options: ChatCompletionsOptions | null;
  /** Settings the account has to provide when `options` is null. */
  readonly requires: readonly string[];
  /** Whether the dialect may send function tools to this host. */
  readonly tools: boolean;
  readonly status: RouteStatus;
  /** Plain-language dialect quirks for this host. */
  readonly quirks: readonly string[];
  /** Set when the host also offers a subscription sign-in, so a picker can offer it. */
  readonly login?: LoginMethod;
  /** Identity headers the host requires on every request beside the credential. */
  readonly headers?: (accountId: string) => Readonly<Record<string, string>>;
  /**
   * Turns the account's checked `route` settings into the dialect options it is stored with and the
   * normalised settings; throws a message for the person when a setting is not acceptable. Only the
   * signed-in person's settings reach it.
   */
  readonly accountOptions?: (
    route: unknown,
    keyed: boolean,
  ) => { readonly options: ChatCompletionsOptions; readonly route: Record<string, string> };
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
  descriptor: ModelListing,
  apiKey: string,
  extraHeaders: Record<string, string> = {},
): { url: string; headers: Record<string, string> } | undefined {
  if (descriptor.modelsUrl === null) return undefined;
  const header = descriptor.auth.header ?? "bearer";
  return {
    url: descriptor.modelsUrl,
    headers: {
      accept: "application/json",
      ...descriptor.modelsHeaders,
      ...(descriptor.auth.key === "none" || descriptor.auth.key === "cloud" || apiKey === ""
        ? {}
        : header === "bearer"
          ? { authorization: `Bearer ${apiKey}` }
          : { [header]: apiKey }),
      ...extraHeaders,
    },
  };
}

/**
 * Live listing, falling back to the built-in defaults when the host has no listing or it is
 * unreachable or malformed. A rejected credential is not hidden: it propagates.
 */
export async function listChatProviderModels(
  descriptor: ModelListing,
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
    // A defect in a parser is not an unreachable host; only a probe failure falls back.
    if (
      !(error instanceof ProviderProbeError) ||
      error.kind === "auth" ||
      error.kind === "forbidden" ||
      error.kind === "cancelled"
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
      | "transport"
      | "requires"
      | "modelsUrl"
      | "modelsHeaders"
      | "parseModels"
      | "tools"
      | "quirks"
      | "login"
      | "headers"
      | "accountOptions"
    >
  >;

/** Fills the common case: a streamed chat route with the generic OpenAI-style listing parser. */
export function defineChatProvider(input: DescriptorInput): ChatProviderDescriptor {
  return {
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
