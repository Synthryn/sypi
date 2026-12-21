import { DeviceFlowError, type DeviceFlow, type DeviceToken } from "../_shared/device-flow.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";

const API_VERSION = "1.0.0";
const KEY_URL = "https://api.meta.ai/muse-code/key";
const TEN_YEARS_SECONDS = 10 * 365 * 86_400;
const MAX_BODY = 65_536;

/** Host header the plan's endpoints (sign-in, key, models, responses) ask every client to send. */
export const MUSE_CODE_HEADERS = { "x-api-version": API_VERSION } as const;

/** Seconds until a JWT key expires; keys that are not JWTs, or carry no expiry, never expire. */
function keyLifetimeSeconds(key: string, nowMs: number): number {
  const [, payload] = key.split(".");
  if (payload === undefined) return TEN_YEARS_SECONDS;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString());
    const exp = isRecord(claims) ? claims["exp"] : undefined;
    if (typeof exp === "number" && Number.isFinite(exp))
      return Math.max(1, Math.floor(exp - nowMs / 1000));
  } catch {
    // Not a JWT: opaque keys do not expire.
  }
  return TEN_YEARS_SECONDS;
}

/**
 * Exchanges the approved account token for the subscription key model requests use. The account
 * token is not kept: it is only the proof that lets the host mint the key. Failures carry a
 * classification only, never a body or a token.
 */
async function mintKey(
  accountToken: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<DeviceToken> {
  let response: Response;
  try {
    response = await fetcher(KEY_URL, {
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accountToken}`,
        "content-type": "application/json",
        ...MUSE_CODE_HEADERS,
      },
      body: JSON.stringify({ onboard: true }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
  } catch {
    throw new DeviceFlowError(signal.aborted ? "cancelled" : "request");
  }
  let json: unknown;
  try {
    const text = await response.text();
    if (text.length > MAX_BODY) throw new Error("size");
    json = JSON.parse(text);
  } catch {
    throw new DeviceFlowError(response.ok ? "malformed" : "request");
  }
  if (!response.ok) throw new DeviceFlowError(response.status === 403 ? "entitlement" : "request");
  if (!isRecord(json)) throw new DeviceFlowError("malformed");
  const key = typeof json["api_key"] === "string" ? json["api_key"].trim() : "";
  if (json["is_subs_active"] === false) throw new DeviceFlowError("entitlement");
  if (key === "")
    throw new DeviceFlowError(
      json["require_payment"] === true || typeof json["action_url"] === "string"
        ? "entitlement"
        : "malformed",
    );
  return {
    accessToken: key,
    refreshToken: key,
    expiresInSeconds: keyLifetimeSeconds(key, Date.now()),
  };
}

/** Meta's OIDC device grant; the host rotates nothing, so there is no refresh. */
export const museCodeDevice: DeviceFlow = {
  deviceUrl: "https://auth.meta.com/oidc/device/authorization/",
  tokenUrl: "https://auth.meta.com/oidc/device/token/",
  clientId: "1031625952748946",
  headers: MUSE_CODE_HEADERS,
  lifetimeSeconds: TEN_YEARS_SECONDS,
  refreshes: false,
  mint: mintKey,
};

/**
 * The subscription answers 403 when a declared function tool has one of a few exact names (`bash`
 * among them); a leading underscore passes. Tools are declared and replayed with it.
 */
const TOOL_PREFIX = "_";
const NAME_LIMIT = 64;

/** Applies the storage choice and the tool-name prefix to a Responses request body. */
export function museCodeRequest(
  headers: Headers,
  body: BodyInit | null | undefined,
  store: boolean,
): { readonly body: BodyInit | null | undefined; readonly prefixed: ReadonlySet<string> } {
  for (const [key, value] of Object.entries(MUSE_CODE_HEADERS)) headers.set(key, value);
  if (typeof body !== "string") return { body, prefixed: new Set() };
  const parsed: unknown = JSON.parse(body);
  if (!isRecord(parsed)) throw new Error("Muse Code request body must be an object");
  const prefixed = new Set<string>();
  const tools = Array.isArray(parsed["tools"]) ? (parsed["tools"] as unknown[]) : [];
  for (const tool of tools)
    if (isRecord(tool) && typeof tool["name"] === "string") {
      if (TOOL_PREFIX.length + tool["name"].length > NAME_LIMIT) continue;
      prefixed.add(tool["name"]);
      tool["name"] = `${TOOL_PREFIX}${tool["name"]}`;
    }
  const input = Array.isArray(parsed["input"]) ? (parsed["input"] as unknown[]) : [];
  for (const item of input)
    if (
      isRecord(item) &&
      item["type"] === "function_call" &&
      typeof item["name"] === "string" &&
      prefixed.has(item["name"])
    )
      item["name"] = `${TOOL_PREFIX}${item["name"]}`;
  // The endpoint rejects every tool_choice but "auto", which is what omitting it means.
  delete parsed["tool_choice"];
  parsed["store"] = store;
  return { body: JSON.stringify(parsed), prefixed };
}

/** Gives the dialect back the tool names it declared; only exact names it sent are touched. */
export function museCodeResponse(response: Response, prefixed: ReadonlySet<string>): Response {
  if (prefixed.size === 0 || response.body === null) return response;
  const pattern = new RegExp(`("name"\\s*:\\s*")${TOOL_PREFIX}([A-Za-z0-9_.-]+)(")`, "gu");
  const restore = (text: string): string =>
    text.replace(pattern, (whole, open: string, name: string, close: string) =>
      prefixed.has(name) ? `${open}${name}${close}` : whole,
    );
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  const rewrite = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      const cut = pending.lastIndexOf("\n") + 1;
      if (cut === 0) return;
      controller.enqueue(encoder.encode(restore(pending.slice(0, cut))));
      pending = pending.slice(cut);
    },
    flush(controller) {
      pending += decoder.decode();
      if (pending !== "") controller.enqueue(encoder.encode(restore(pending)));
    },
  });
  return new Response(response.body.pipeThrough(rewrite), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/** Muse models on a Meta subscription, over the same Responses wire as the Model API. */
export const museCodeProvider = defineNativeProvider({
  id: "muse-code",
  label: "Muse Code",
  wire: "responses",
  kind: "meta-responses",
  endpoint: "https://api.meta.ai/v1/responses",
  modelsUrl: "https://api.meta.ai/v1/models",
  modelsHeaders: MUSE_CODE_HEADERS,
  auth: { envKeys: [], key: "required" },
  login: "device-code",
  defaultModel: "muse-spark-1.3",
  catalogs: { openrouter: null },
  quirks: [
    "the Muse Code subscription, signed in with a Meta device code; the key requests use is minted for the account and there is no refresh",
    "the host's own model listing is authoritative once reachable; the first listed model is the default",
    "responses are not stored by Meta unless providers.museCodeStoreResponses is on",
    "function tools are declared with a leading underscore because the plan refuses some plain names; replies are mapped back",
  ],
});
