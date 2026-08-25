import { boundedWebResponse, parseBoundedJson } from "./guard.js";
function asRecord(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value;
}
function asArray(value) {
  return Array.isArray(value) ? value : [];
}
function str(record, key) {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}
/**
 * Anthropic's server-side search returns its hits inside a tool-result block:
 * the assistant's prose is a summary, and the citable result list is what we
 * want, so the block is read directly rather than the text.
 */
const ANTHROPIC = {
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
    const items = [];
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
const OPENAI = {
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
    const items = [];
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
const GOOGLE = {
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
    const items = [];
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
/** Narrow one loosely-typed model field to a usable string. */
function modelField(value) {
  return typeof value === "string" ? value : "";
}
/**
 * What the native leg needs about the active model, or undefined when the host
 * exposes no model. The credential is resolved ONLY when a native spec matches
 * the model's provider and API, so the ordinary case never touches the keyring.
 */
export async function nativeAccess(ctx) {
  const model = ctx.model;
  const registry = ctx.modelRegistry;
  if (model === undefined) return undefined;
  const access = {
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
export const NATIVE_SEARCH_SPECS = [ANTHROPIC, OPENAI, GOOGLE];
/** Why the native leg cannot run for this access, or undefined when it can. */
export function nativeSearchRefusal(access) {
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
export async function nativeSearch(query, limit, access, io, signal) {
  const refusal = nativeSearchRefusal(access);
  if (refusal !== undefined) throw new Error(`native search unavailable — ${refusal}`);
  const spec = NATIVE_SEARCH_SPECS.find((entry) => entry.provider === access.provider);
  if (spec === undefined || access.apiKey === undefined) {
    throw new Error(`native search unavailable — no spec for ${access.provider}`);
  }
  const base = access.baseUrl.endsWith("/") ? access.baseUrl.slice(0, -1) : access.baseUrl;
  const init = {
    method: "POST",
    headers: spec.headers(access.apiKey),
    redirect: "manual",
    body: JSON.stringify(spec.body(query, limit, access.modelId)),
  };
  const response = await boundedWebResponse(io, `${base}${spec.path(access)}`, init, signal);
  if (response.status >= 400) {
    throw new Error(`${spec.label} returned HTTP ${response.status}`);
  }
  let payload;
  try {
    payload = parseBoundedJson(response.body);
  } catch {
    throw new Error(`${spec.label} did not return JSON`);
  }
  return spec.parse(payload).slice(0, limit);
}
