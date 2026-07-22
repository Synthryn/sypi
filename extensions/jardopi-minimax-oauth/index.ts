/**
 * jardopi-minimax-oauth — MiniMax Coding Plan subscription OAuth.
 *
 * Pi's native `minimax` provider is API-key only AND points at the
 * Anthropic-compat endpoint (`/anthropic`), whose M2.x streaming leaks
 * `reasoning_content` as OpenAI-style delta chunks into visible output. This
 * re-registers `minimax` on the OpenAI-compatible endpoint (`/v1`, api
 * `openai-completions`) and attaches the Coding Plan OAuth flow so `/login`
 * puts MiniMax on the subscription. The flow (reversed from OpenClaw's
 * `extensions/minimax/oauth.ts`) is a PKCE + user_code grant, not plain
 * RFC-8628, so it is implemented here rather than on core/oauth-device.
 * Identity is the official Coding Plan client id — never `jardopi` (L6);
 * endpoints are host-pinned to MiniMax's own domains. The API host comes from
 * `profile.providers.minimax.host` (region-selecting; empty = region default),
 * with the legacy `MINIMAX_API_HOST` env as an override. `MINIMAX_API_KEY` stays
 * as the secret fallback (with an accidental `oauth:` prefix stripped) and, like
 * the OAuth tokens, is never read from the profile.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, readExtConfig, readProfile, type OAuthTokens } from "../../core/index.ts";
import { OAuthError } from "../../core/oauth-device.ts";

export type MinimaxRegion = "global" | "cn";

/** Official MiniMax Coding Plan OAuth client id (from OpenClaw) — L6: never `jardopi`. */
export const MINIMAX_CLIENT_ID = "78257093-7e40-4613-99e0-527b14b39113";
export const MINIMAX_OAUTH_SCOPE = "group_id profile model.completion";
export const MINIMAX_USER_CODE_GRANT = "urn:ietf:params:oauth:grant-type:user_code";

/** Host-pinned to official MiniMax domains. */
export const MINIMAX_OAUTH_HOSTS: Record<MinimaxRegion, string> = {
  global: "https://account.minimax.io",
  cn: "https://account.minimaxi.com",
};
export const MINIMAX_API_HOSTS: Record<MinimaxRegion, string> = {
  global: "https://api.minimax.io",
  cn: "https://api.minimaxi.com",
};

/** MiniMax `expired_in` heuristics (mirrors OpenClaw): below this, relative seconds. */
const RELATIVE_SECONDS_THRESHOLD = 1_000_000_000;
/** Below this (and above the relative threshold), epoch seconds; above, epoch ms. */
const ABSOLUTE_MS_THRESHOLD = 1_000_000_000_000;
const DEFAULT_POLL_INTERVAL_MS = 2000;
const FALLBACK_LOGIN_WINDOW_MS = 900_000;

export function deviceAuthUrl(region: MinimaxRegion): string {
  return `${MINIMAX_OAUTH_HOSTS[region]}/oauth2/device/code`;
}

export function tokenUrl(region: MinimaxRegion): string {
  return `${MINIMAX_OAUTH_HOSTS[region]}/oauth2/token`;
}

/** CN when the resolved host points at minimaxi.com; global otherwise. */
export function resolveRegion(host: string): MinimaxRegion {
  return host.includes("minimaxi.com") ? "cn" : "global";
}

/** OpenAI-compatible chat base URL for a resolved host ("" = region default), + /v1. */
export function resolveApiBaseUrl(host: string): string {
  const base = host !== "" ? host.replace(/\/+$/, "") : MINIMAX_API_HOSTS[resolveRegion(host)];
  return `${base}/v1`;
}

/** Non-secret minimax provider config, folded into `profile.providers.minimax`. */
export interface MinimaxProviderConfig {
  /** API host base (region-selecting); env `MINIMAX_API_HOST` overrides. "" = region default. */
  host: string;
}

/**
 * Resolve the effective MiniMax API host: `profile.providers.minimax.host` is
 * the base (empty = region default), and `MINIMAX_API_HOST` overrides it. A
 * present-but-malformed profile value falls back to the default AND fires
 * `onBadKey` once, so a mistyped setting is surfaced rather than swallowed.
 */
export function resolveMinimaxHost(
  cwd?: string,
  onBadKey?: (message: string, key: string) => void,
): string {
  const profile = readProfile(activeProfile(cwd)) as unknown as
    | { providers?: Record<string, unknown> }
    | undefined;
  const block = profile?.providers?.["minimax"];
  const base = readExtConfig<MinimaxProviderConfig>(
    block,
    { host: (raw) => (typeof raw === "string" ? raw : undefined) },
    { host: "" },
    { scope: "providers.minimax", ...(onBadKey !== undefined ? { onBadKey } : {}) },
  ).host;
  const override = process.env["MINIMAX_API_HOST"];
  return override !== undefined && override !== "" ? override : base;
}

/** sinamtz safeguard: a stored key accidentally saved as `oauth:...` 401s raw. */
export function stripOauthPrefix(key: string): string {
  return key.startsWith("oauth:") ? key.slice("oauth:".length) : key;
}

export interface OAuthCredentialsLike {
  access: string;
  refresh?: string;
  expires?: number;
}

interface LoginCallbacks {
  onAuth: (info: { url: string }) => void;
  onPrompt?: (info: { message: string }) => Promise<string> | void;
}

export interface MinimaxOAuthDeps {
  region: MinimaxRegion;
  clientId: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: (size: number) => Buffer;
}

function str(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function num(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  form: Record<string, string>,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      ...extraHeaders,
    },
    body: new URLSearchParams(form).toString(),
  });
  const body: unknown = await response.json().catch(() => ({}));
  return {
    status: response.status,
    body: typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {},
  };
}

/** Normalize MiniMax token `expired_in` (relative s / epoch s / epoch ms) to epoch ms. */
export function normalizeExpires(value: number, nowMs: number): number {
  if (value < RELATIVE_SECONDS_THRESHOLD) return nowMs + value * 1000;
  if (value < ABSOLUTE_MS_THRESHOLD) return value * 1000;
  return value;
}

type TokenPollResult =
  | { kind: "success"; tokens: OAuthTokens }
  | { kind: "pending" }
  | { kind: "error"; code: string; message: string };

/**
 * MiniMax's token endpoint is non-standard: HTTP 200 with a `status` field
 * ("success" | "error" | anything-else = still pending), tokens flat in the
 * body, expiry in `expired_in`.
 */
function parseTokenResponse(
  response: { status: number; body: Record<string, unknown> },
  nowMs: number,
): TokenPollResult {
  const baseResp = response.body["base_resp"];
  const baseMsg =
    typeof baseResp === "object" && baseResp !== null
      ? str(baseResp as Record<string, unknown>, "status_msg")
      : undefined;
  if (response.status !== 200) {
    return {
      kind: "error",
      code: "token_request_failed",
      message: baseMsg ?? `MiniMax token request failed (HTTP ${response.status})`,
    };
  }
  const status = str(response.body, "status");
  if (status === "error") {
    return {
      kind: "error",
      code: "authorization_error",
      message: baseMsg ?? "MiniMax OAuth returned an error",
    };
  }
  if (status !== "success") return { kind: "pending" };
  const access = str(response.body, "access_token");
  const expiredIn = num(response.body, "expired_in");
  if (access === undefined || expiredIn === undefined) {
    return {
      kind: "error",
      code: "invalid_response",
      message: "MiniMax token response missing access_token or expired_in",
    };
  }
  const tokens: OAuthTokens = { access, expires: normalizeExpires(expiredIn, nowMs) };
  const refresh = str(response.body, "refresh_token");
  if (refresh !== undefined) tokens.refresh = refresh;
  return { kind: "success", tokens };
}

function toCredentials(tokens: OAuthTokens): OAuthCredentialsLike {
  const creds: OAuthCredentialsLike = { access: tokens.access };
  if (tokens.refresh !== undefined) creds.refresh = tokens.refresh;
  if (tokens.expires !== undefined) creds.expires = tokens.expires;
  return creds;
}

/** Build the provider OAuth config (login/refresh/getApiKey). Deps injectable. */
export function buildMinimaxOAuth(deps: MinimaxOAuthDeps): {
  name: string;
  login: (callbacks: LoginCallbacks) => Promise<OAuthCredentialsLike>;
  refreshToken: (credentials: OAuthCredentialsLike) => Promise<OAuthCredentialsLike>;
  getApiKey: (credentials: OAuthCredentialsLike) => string;
} {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep =
    deps.sleep ??
    ((ms: number): Promise<void> =>
      new Promise((resolveSleep) => {
        setTimeout(resolveSleep, ms);
      }));
  const now = deps.now ?? Date.now;
  const random = deps.random ?? randomBytes;

  return {
    name: "MiniMax (Coding Plan)",
    async login(callbacks) {
      const verifier = random(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const state = random(16).toString("base64url");

      const start = await postForm(
        fetchImpl,
        deviceAuthUrl(deps.region),
        {
          response_type: "code",
          client_id: deps.clientId,
          scope: MINIMAX_OAUTH_SCOPE,
          code_challenge: challenge,
          code_challenge_method: "S256",
          state,
        },
        { "x-request-id": randomUUID() },
      );
      if (start.status !== 200) {
        throw new OAuthError(
          str(start.body, "error") ?? "device_auth_failed",
          `MiniMax authorization request failed (HTTP ${start.status})`,
        );
      }
      const userCode = str(start.body, "user_code");
      const verificationUri = str(start.body, "verification_uri");
      if (userCode === undefined || verificationUri === undefined) {
        throw new OAuthError(
          "invalid_response",
          "MiniMax authorization response missing user_code or verification_uri",
        );
      }
      if (str(start.body, "state") !== state) {
        throw new OAuthError("state_mismatch", "MiniMax OAuth state mismatch — aborting login");
      }

      callbacks.onAuth({ url: verificationUri });
      void callbacks.onPrompt?.({
        message: `MiniMax: open ${verificationUri} and approve; if prompted, enter code ${userCode}`,
      });

      // The authorization endpoint returns an absolute epoch-ms deadline in
      // `expired_in` (per OpenClaw); guard against a stale/relative value.
      const rawDeadline = num(start.body, "expired_in");
      const deadline =
        rawDeadline !== undefined && rawDeadline > now()
          ? rawDeadline
          : now() + FALLBACK_LOGIN_WINDOW_MS;
      const rawInterval = num(start.body, "interval");
      const intervalMs =
        rawInterval !== undefined && rawInterval > 0 ? rawInterval : DEFAULT_POLL_INTERVAL_MS;

      while (now() < deadline) {
        const poll = await postForm(fetchImpl, tokenUrl(deps.region), {
          grant_type: MINIMAX_USER_CODE_GRANT,
          client_id: deps.clientId,
          user_code: userCode,
          code_verifier: verifier,
        });
        const result = parseTokenResponse(poll, now());
        if (result.kind === "success") return toCredentials(result.tokens);
        if (result.kind === "error") throw new OAuthError(result.code, result.message);
        if (now() >= deadline) break;
        await sleep(intervalMs);
      }
      throw new OAuthError("expired_token", "MiniMax login window expired before authorization");
    },
    async refreshToken(credentials) {
      if (credentials.refresh === undefined) return credentials;
      // Standard refresh_token grant against the same token endpoint. The
      // response is parsed with MiniMax's non-standard `status` envelope;
      // OpenClaw never exercises refresh explicitly, so on failure Pi falls
      // back to asking for a fresh /login.
      const response = await postForm(fetchImpl, tokenUrl(deps.region), {
        grant_type: "refresh_token",
        refresh_token: credentials.refresh,
        client_id: deps.clientId,
      });
      const result = parseTokenResponse(response, now());
      if (result.kind !== "success") {
        const message =
          result.kind === "error" ? result.message : "MiniMax token refresh returned no tokens";
        throw new OAuthError("refresh_failed", message);
      }
      const tokens =
        result.tokens.refresh === undefined
          ? { ...result.tokens, refresh: credentials.refresh }
          : result.tokens;
      return toCredentials(tokens);
    },
    getApiKey(credentials) {
      return stripOauthPrefix(credentials.access);
    },
  };
}

interface MinimaxModel {
  id: string;
  name: string;
  api: "openai-completions";
  baseUrl: string;
  reasoning: boolean;
  input: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
}

/** Pi's native minimax catalog, re-based onto the OpenAI-compatible endpoint. */
export function buildMinimaxModels(baseUrl: string): MinimaxModel[] {
  return [
    {
      id: "MiniMax-M3",
      name: "MiniMax-M3",
      api: "openai-completions",
      baseUrl,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0 },
      contextWindow: 1_000_000,
      maxTokens: 128_000,
    },
    {
      id: "MiniMax-M2.7",
      name: "MiniMax-M2.7",
      api: "openai-completions",
      baseUrl,
      reasoning: true,
      input: ["text"],
      cost: { input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0.375 },
      contextWindow: 204_800,
      maxTokens: 131_072,
    },
    {
      id: "MiniMax-M2.7-highspeed",
      name: "MiniMax-M2.7-highspeed",
      api: "openai-completions",
      baseUrl,
      reasoning: true,
      input: ["text"],
      cost: { input: 0.6, output: 2.4, cacheRead: 0.06, cacheWrite: 0.375 },
      contextWindow: 204_800,
      maxTokens: 131_072,
    },
  ];
}

export default function (pi: ExtensionAPI): void {
  // Config is resolved at load (registerProvider is synchronous). A mistyped
  // profile value is captured here and surfaced once at session start, where a
  // `ctx.ui` exists to notify the user.
  const warnings: string[] = [];
  const host = resolveMinimaxHost(undefined, (message) => {
    warnings.push(message);
  });
  const region = resolveRegion(host);
  const baseUrl = resolveApiBaseUrl(host);
  const oauth = buildMinimaxOAuth({ region, clientId: MINIMAX_CLIENT_ID });
  const envKey = process.env["MINIMAX_API_KEY"];
  // Re-register Pi's `minimax` provider: `models` replaces the native
  // Anthropic-endpoint catalog with the OpenAI-compatible one, and `oauth`
  // attaches /login. Double-cast: our OAuth credential shape is structurally
  // compatible with the provider's generic OAuthConfig but not nominally
  // assignable through it (same seam as jardopi-xai-oauth).
  const config = {
    name: "MiniMax",
    baseUrl,
    api: "openai-completions",
    models: buildMinimaxModels(baseUrl),
    ...(envKey !== undefined && envKey !== "" ? { apiKey: stripOauthPrefix(envKey) } : {}),
    oauth,
  } as unknown as Parameters<ExtensionAPI["registerProvider"]>[1];
  pi.registerProvider("minimax", config);
  if (warnings.length > 0) {
    pi.on("session_start", (_event, ctx) => {
      for (const message of warnings) ctx.ui.notify(message, "warning");
    });
  }
}
