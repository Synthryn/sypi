/**
 * sypi-web/native: the provider-native search leg.
 *
 * Some model providers run a search tool on their own servers. Where one does,
 * asking it is better than scraping — but it is a leg, never the design: most
 * providers offer nothing of the kind, so the chain in `chain.ts` has to stand
 * up with this leg absent.
 *
 * No credential is ever collected for this. It reuses the model credential the
 * user already configured, which is the one credential this project asks for.
 * Two rules keep that honest:
 *
 *  - A subscription OAuth token is NEVER used here. Those requests are bound to
 *    a first-party client identity that belongs to the interactive session; a
 *    side request carrying it would be misrepresenting who is calling.
 *  - A provider only qualifies when the active model also uses that provider's
 *    own API. An OpenAI-compatible proxy answering on a provider's name has no
 *    server-side search tool, and asking for one corrupts the request.
 *
 * A row that has drifted from its provider's wire format fails closed: the leg
 * throws, the chain records it and moves to the keyless scrape legs.
 */
import type { SearchItem } from "./search.ts";
import { boundedWebResponse, parseBoundedJson, type WebIo } from "./guard.ts";

/**
 * What the host knows about the active model's credential, narrowed for this
 * leg. The narrow is structural (unknown fields) so the full ExtensionContext
 * from the tool execution satisfies it without importing host internals.
 */
export interface NativeSearchAccess {
  /** Provider id of the active model (e.g. the id `models.json` registers). */
  provider: string;
  /** The model's API shape, so a compatible-proxy model is not mistaken for the real one. */
  api: string;
  /** Model id to name in the request. */
  modelId: string;
  /** Provider base URL from the model registry, never from the model's output. */
  baseUrl: string;
  /** Resolved key for a plain API request; absent when the host could not resolve one. */
  apiKey: string | undefined;
  /** True when the credential is a subscription OAuth token (disqualifying). */
  oauth: boolean;
}

/** One provider's server-side search, as data. */
export interface NativeSearchSpec {
  readonly provider: string;
  readonly label: string;
  /** The provider's own API shape; a model on any other shape is skipped. */
  readonly api: string;
  /** Request path appended to the model's base URL. */
  path(access: NativeSearchAccess): string;
  headers(apiKey: string): Record<string, string>;
  body(query: string, limit: number, modelId: string): unknown;
  parse(payload: unknown): SearchItem[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Anthropic's server-side search returns its hits inside a tool-result block:
 * the assistant's prose is a summary, and the citable result list is what we
 * want, so the block is read directly rather than the text.
 */
const ANTHROPIC: NativeSearchSpec = {
  provider: "anthropic",
  label: "Anthropic native search",
  api: "anthropic-messages",
  path: () => "/v1/messages",
  headers: (apiKey) => ({
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
  }),
  body: (query, _limit, modelId) => ({
    model: modelId,
    max_tokens: 1024,
    messages: [{ role: "user", content: `Search the web for: ${query}` }],
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }],
  }),
  parse: (payload) => {
    const items: SearchItem[] = [];
    for (const block of asArray(asRecord(payload)?.["content"])) {
      const record = asRecord(block);
      if (record?.["type"] !== "web_search_tool_result") continue;
      for (const entry of asArray(record["content"])) {
        const hit = asRecord(entry);
        if (hit === undefined || hit["type"] !== "web_search_result") continue;
        const url = str(hit, "url");
        if (url === undefined) continue;
        items.push({ title: str(hit, "title") ?? url, url, snippet: str(hit, "page_age") ?? "" });
      }
    }
    return items;
  },
};

/**
 * OpenAI's responses API reports its search hits as URL citations annotated
 * onto the assistant message rather than as a separate result block.
 */
const OPENAI: NativeSearchSpec = {
  provider: "openai",
  label: "OpenAI native search",
  api: "openai-responses",
  path: () => "/responses",
  headers: (apiKey) => ({
    authorization: `Bearer ${apiKey}`,
    "content-type": "application/json",
  }),
  body: (query, limit, modelId) => ({
    model: modelId,
    input: `Search the web for: ${query}. List the ${limit} most relevant sources.`,
    tools: [{ type: "web_search" }],
  }),
  parse: (payload) => {
    const items: SearchItem[] = [];
    for (const output of asArray(asRecord(payload)?.["output"])) {
      const message = asRecord(output);
      if (message?.["type"] !== "message") continue;
      for (const part of asArray(message["content"])) {
        for (const annotation of asArray(asRecord(part)?.["annotations"])) {
          const cite = asRecord(annotation);
          if (cite === undefined || cite["type"] !== "url_citation") continue;
          const url = str(cite, "url");
          if (url === undefined) continue;
          items.push({ title: str(cite, "title") ?? url, url, snippet: "" });
        }
      }
    }
    return items;
  },
};

/**
 * Google's grounding tool reports its sources as grounding chunks hanging off
 * the candidate, not as content parts.
 */
const GOOGLE: NativeSearchSpec = {
  provider: "google",
  label: "Google native search",
  api: "google-generative-ai",
  path: (access) => `/v1beta/models/${access.modelId}:generateContent`,
  headers: (apiKey) => ({
    "x-goog-api-key": apiKey,
    "content-type": "application/json",
  }),
  body: (query) => ({
    contents: [{ role: "user", parts: [{ text: `Search the web for: ${query}` }] }],
    tools: [{ google_search: {} }],
  }),
  parse: (payload) => {
    const items: SearchItem[] = [];
    for (const candidate of asArray(asRecord(payload)?.["candidates"])) {
      const metadata = asRecord(asRecord(candidate)?.["groundingMetadata"]);
      for (const chunk of asArray(metadata?.["groundingChunks"])) {
        const web = asRecord(asRecord(chunk)?.["web"]);
        if (web === undefined) continue;
        const url = str(web, "uri");
        if (url === undefined) continue;
        items.push({ title: str(web, "title") ?? url, url, snippet: "" });
      }
    }
    return items;
  },
};

/** The subset of the host context the native leg reads; both fields are absent in headless seams. */
type NativeAccessCtx = {
  model?:
    | {
        provider: unknown;
        api: unknown;
        id: unknown;
        baseUrl: unknown;
      }
    | undefined;
  modelRegistry?: {
    isUsingOAuth(model: unknown): boolean;
    getApiKeyAndHeaders(
      model: unknown,
    ): Promise<{ ok: true; apiKey?: string } | { ok: false; error: string }>;
  };
};

/** Narrow one loosely-typed model field to a usable string. */
function modelField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * What the native leg needs about the active model, or undefined when the host
 * exposes no model. The credential is resolved ONLY when a native spec matches
 * the model's provider and API, so the ordinary case never touches the keyring.
 */
export async function nativeAccess(ctx: NativeAccessCtx): Promise<NativeSearchAccess | undefined> {
  const model = ctx.model;
  const registry = ctx.modelRegistry;
  if (model === undefined) return undefined;
  const access: NativeSearchAccess = {
    provider: modelField(model.provider),
    api: modelField(model.api),
    modelId: modelField(model.id),
    baseUrl: modelField(model.baseUrl),
    apiKey: undefined,
    oauth: false,
  };
  const supported = NATIVE_SEARCH_SPECS.some(
    (spec) => spec.provider === access.provider && spec.api === access.api,
  );
  if (!supported || registry === undefined) return access;
  try {
    if (registry.isUsingOAuth(model)) return { ...access, oauth: true };
    const resolved = await registry.getApiKeyAndHeaders(model);
    if (resolved.ok) return { ...access, apiKey: resolved.apiKey };
  } catch {
    // an unresolvable credential disqualifies the leg; the chain reports it
  }
  return access;
}

/** Every provider whose server-side search this leg knows how to ask. */
export const NATIVE_SEARCH_SPECS: readonly NativeSearchSpec[] = [ANTHROPIC, OPENAI, GOOGLE];

/** Why the native leg cannot run for this access, or undefined when it can. */
export function nativeSearchRefusal(access: NativeSearchAccess | undefined): string | undefined {
  if (access === undefined) return "no active model";
  const spec = NATIVE_SEARCH_SPECS.find((entry) => entry.provider === access.provider);
  if (spec === undefined) return `provider ${access.provider} has no native search`;
  if (spec.api !== access.api) {
    return access.api === ""
      ? `no API shape reported for the active ${access.provider} model`
      : `${access.provider} model uses the ${access.api} API, which has no native search`;
  }
  if (access.oauth) return "subscription credentials are not reused for side requests";
  if (access.apiKey === undefined) return `no ${access.provider} API credential resolved`;
  return undefined;
}

/**
 * Ask the active provider's server-side search.
 *
 * The production transport applies the same scheme, literal-address, and DNS
 * checks as SafeHttp before it sends this POST. Its response is then read under
 * a deadline and byte budget before parsing.
 */
export async function nativeSearch(
  query: string,
  limit: number,
  access: NativeSearchAccess,
  io: WebIo,
  signal?: AbortSignal,
): Promise<SearchItem[]> {
  const refusal = nativeSearchRefusal(access);
  if (refusal !== undefined) throw new Error(`native search unavailable — ${refusal}`);
  const spec = NATIVE_SEARCH_SPECS.find((entry) => entry.provider === access.provider);
  if (spec === undefined || access.apiKey === undefined) {
    throw new Error(`native search unavailable — no spec for ${access.provider}`);
  }
  const base = access.baseUrl.endsWith("/") ? access.baseUrl.slice(0, -1) : access.baseUrl;
  const init: Omit<Parameters<WebIo["transport"]>[1], "signal"> = {
    method: "POST",
    headers: spec.headers(access.apiKey),
    redirect: "manual",
    body: JSON.stringify(spec.body(query, limit, access.modelId)),
  };
  const response = await boundedWebResponse(io, `${base}${spec.path(access)}`, init, signal);
  if (response.status >= 400) {
    throw new Error(`${spec.label} returned HTTP ${response.status}`);
  }
  let payload: unknown;
  try {
    payload = parseBoundedJson(response.body);
  } catch {
    throw new Error(`${spec.label} did not return JSON`);
  }
  return spec.parse(payload).slice(0, limit);
}
