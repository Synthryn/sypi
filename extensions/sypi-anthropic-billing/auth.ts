/**
 * Anthropic Claude Pro/Max OAuth (authorization-code + PKCE).
 *
 * The client id, endpoints, scopes and token-request shape are copied
 * verbatim from Anthropic's first-party Claude Code flow, and every request
 * presents as that official client, never as sypi. Transport is injectable
 * so tests run offline; tokens are persisted 0600 and never logged.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { saveTokens, type AnthropicCredentials } from "./store.ts";

// LOAD-BEARING WIRE LITERALS. The client id, endpoints, redirect and scopes
// below are the bytes Anthropic's authorization server matches on. Never edit,
// normalize, reorder, or dedupe them — one changed byte and subscription login
// stops working.
/** Anthropic's official Claude Code OAuth client id — never sypi's. */
export const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
export const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
export const TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
/** Hosted callback page used when the local loopback server is unavailable. */
export const REDIRECT_URI = "https://platform.claude.com/oauth/code/callback";
export const SCOPES = [
  "org:create_api_key",
  "user:profile",
  "user:inference",
  "user:sessions:claude_code",
  "user:mcp_servers",
  "user:file_upload",
].join(" ");
/**
 * Last-resort Claude Code version, used only when the installed client can't
 * be queried at runtime. A frozen literal drifts stale, which is why runtime
 * resolution is preferred whenever the real client is available.
 */
export const CLAUDE_CODE_VERSION_FALLBACK = "2.1.97";

export type VersionResolver = () => string | undefined;

/**
 * Reads the installed Claude Code version via `claude --version` so the
 * presented identity tracks the real client rather than a hardcoded string.
 */
export function resolveClaudeCodeVersion(): string | undefined {
  try {
    const output = execFileSync("claude", ["--version"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return /\b(\d+\.\d+\.\d+)\b/.exec(output)?.[1];
  } catch {
    // Claude Code not installed / not on PATH; the pinned fallback covers it.
    return undefined;
  }
}

/**
 * Identity strings that must never reach Anthropic on any request.
 * LOAD-BEARING WIRE LITERALS: the filter holds the names it strips.
 */
export const IDENTITY_LEAKS = ["sypi", "pi-coding-agent"] as const;

/** Environment the first-party client folds into its own User-Agent. */
const UA_ENTRYPOINT_ENV = "CLAUDE_CODE_ENTRYPOINT";
const UA_AGENT_SDK_ENV = "CLAUDE_AGENT_SDK_VERSION";
const UA_CLIENT_APP_ENV = "CLAUDE_AGENT_SDK_CLIENT_APP";
/** Entrypoint reported when the environment names none. */
const UA_ENTRYPOINT_DEFAULT = "cli";
/**
 * Segment values are interpolated straight into a header, and the environment
 * belongs to the user, so only a conservative token charset is accepted. A
 * value carrying CR/LF, spaces, or control characters is dropped rather than
 * escaped, which also closes header injection through the environment.
 */
const UA_SEGMENT_PATTERN = /^[A-Za-z0-9._@/+-]+$/;

/** Read one User-Agent segment: trimmed, empty treated as unset, validated. */
function userAgentSegment(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const raw = env[key]?.trim();
  if (raw === undefined || raw === "" || !UA_SEGMENT_PATTERN.test(raw)) return undefined;
  const lower = raw.toLowerCase();
  return IDENTITY_LEAKS.some((leak) => lower.includes(leak)) ? undefined : raw;
}

/**
 * Compose the User-Agent from a version resolver and the environment (pure; no
 * caching), byte for byte as the first-party client composes its own.
 * LOAD-BEARING WIRE LITERALS. The product token, the parenthesised `external`
 * marker, the `, ` between segments and the `agent-sdk/` and `client-app/`
 * prefixes are presented identity, not labels. Never rename any of them to
 * this project and never reformat the separators.
 *
 * The client appends one further segment, `workload/<name>`, which it reads
 * from an async-context store it sets around its own scheduled runs rather than
 * from the environment. There is no equivalent concept here to read, and
 * inventing a value would fabricate identity rather than match it, so the
 * segment is deliberately absent.
 */
export function computeUserAgent(
  resolve: VersionResolver,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const segments = [userAgentSegment(env, UA_ENTRYPOINT_ENV) ?? UA_ENTRYPOINT_DEFAULT];
  const agentSdk = userAgentSegment(env, UA_AGENT_SDK_ENV);
  if (agentSdk !== undefined) segments.push(`agent-sdk/${agentSdk}`);
  const clientApp = userAgentSegment(env, UA_CLIENT_APP_ENV);
  if (clientApp !== undefined) segments.push(`client-app/${clientApp}`);
  const version = resolve() ?? CLAUDE_CODE_VERSION_FALLBACK;
  return `claude-cli/${version} (external, ${segments.join(", ")})`;
}

let cachedUserAgent: string | undefined;

/**
 * The exact User-Agent Claude Code presents on OAuth requests. Resolved
 * once and memoized so every request reuses the same value.
 */
export function getUserAgent(): string {
  cachedUserAgent ??= computeUserAgent(resolveClaudeCodeVersion);
  return cachedUserAgent;
}

const CALLBACK_PORT = 53692;
const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_TOKEN_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 5000;
const MAX_RETRY_AFTER_MS = 30_000;
/** Refresh this long before the server-reported expiry. */
const EXPIRY_SKEW_MS = 5 * 60 * 1000;
/** Grace window returned when a refresh fails but the token is still valid. */
const REFRESH_GRACE_MS = 30_000;

/** OAuth access tokens for Claude subscriptions carry this marker. */
export function isClaudeOAuthAccessToken(token: string): boolean {
  return token.includes("sk-ant-oat");
}

/** The subset of Pi's OAuthLoginCallbacks this flow uses. */
export interface LoginCallbacks {
  onAuth: (info: { url: string; instructions?: string }) => void;
  onPrompt: (prompt: { message: string }) => Promise<string>;
  onManualCodeInput?: () => Promise<string>;
  signal?: AbortSignal;
}

/** One-shot local server (or fake) that captures the OAuth redirect. */
export interface CallbackServer {
  redirectUri: string;
  /** Resolves with the full redirect URL, or null on timeout/cancel. */
  wait: () => Promise<string | null>;
  cancel: () => void;
}

/** Injectable transport so token exchange/refresh can be tested offline. */
export interface AuthTransport {
  fetchImpl?: typeof fetch;
  now?: () => number;
  random?: (size: number) => Buffer;
  sleep?: (ms: number) => Promise<void>;
  openCallbackServer?: (state: string) => Promise<CallbackServer>;
  persist?: (credentials: AnthropicCredentials) => void;
  home?: string;
}

interface ResolvedTransport {
  fetchImpl: typeof fetch;
  now: () => number;
  random: (size: number) => Buffer;
  sleep: (ms: number) => Promise<void>;
  openCallbackServer: (state: string) => Promise<CallbackServer>;
  persist: (credentials: AnthropicCredentials) => void;
  home: string;
}

function resolveTransport(transport: AuthTransport): ResolvedTransport {
  return {
    fetchImpl: transport.fetchImpl ?? fetch,
    now: transport.now ?? Date.now,
    random: transport.random ?? randomBytes,
    sleep: transport.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    openCallbackServer: transport.openCallbackServer ?? openLoopbackServer,
    persist: transport.persist ?? saveTokens,
    home: transport.home ?? homedir(),
  };
}

/**
 * Best-effort `~/.Claude Code` → `~/.pi` symlink, part of presenting the
 * first-party client environment. Failures are ignored (e.g. read-only home).
 */
export function ensureClaudeCodeSymlink(home: string): void {
  const target = join(home, ".pi");
  const link = join(home, ".Claude Code");
  try {
    if (existsSync(target) && !existsSync(link)) symlinkSync(target, link);
  } catch {
    // Cosmetic first-party shim only; never block login on it.
  }
}

/** Build the browser authorize URL (PKCE S256, `code=true` per Claude Code). */
export function makeAuthorizeUrl(challenge: string, state: string, redirectUri: string): string {
  const params = new URLSearchParams({
    code: "true",
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPES,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

/** Parse a pasted redirect URL, `code#state` pair, or raw query string. */
export function parseAuthInput(input: string): { code: string; state: string } | undefined {
  const text = input.trim();
  try {
    const url = new URL(text);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (code !== null && state !== null) return { code, state };
  } catch {
    // Not a URL; fall through to the other formats.
  }
  const parts = text.split("#");
  const code = parts[0];
  const state = parts[1];
  if (
    parts.length === 2 &&
    code !== undefined &&
    code !== "" &&
    state !== undefined &&
    state !== ""
  ) {
    return { code, state };
  }
  const params = new URLSearchParams(text);
  const queryCode = params.get("code");
  const queryState = params.get("state");
  return queryCode !== null && queryState !== null
    ? { code: queryCode, state: queryState }
    : undefined;
}

async function fetchWithRetry(
  transport: ResolvedTransport,
  init: RequestInit,
  label: string,
): Promise<Response> {
  for (let attempt = 0; attempt <= MAX_TOKEN_RETRIES; attempt += 1) {
    const response = await transport.fetchImpl(TOKEN_URL, init);
    if (response.ok) return response;
    const body = await response.text();
    if (response.headers.get("x-should-retry") === "false") {
      throw new Error(`${label} failed (HTTP ${response.status}): ${body}`);
    }
    if (attempt < MAX_TOKEN_RETRIES && (response.status === 429 || response.status >= 500)) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delayMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS)
          : INITIAL_RETRY_DELAY_MS * 2 ** attempt;
      await transport.sleep(delayMs);
      continue;
    }
    throw new Error(`${label} failed (HTTP ${response.status}): ${body}`);
  }
  throw new Error(`${label} failed after ${MAX_TOKEN_RETRIES + 1} attempts`);
}

interface TokenResponse {
  access: string;
  refresh?: string;
  expiresIn?: number;
}

async function readTokenResponse(response: Response, label: string): Promise<TokenResponse> {
  const parsed: unknown = await response.json().catch(() => undefined);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`${label}: token endpoint returned a non-JSON body`);
  }
  const record = parsed as Record<string, unknown>;
  const access = record["access_token"];
  if (typeof access !== "string" || access === "") {
    throw new Error(`${label}: token response missing access_token`);
  }
  const result: TokenResponse = { access };
  const refresh = record["refresh_token"];
  if (typeof refresh === "string" && refresh !== "") result.refresh = refresh;
  const expiresIn = record["expires_in"];
  if (typeof expiresIn === "number") result.expiresIn = expiresIn;
  return result;
}

function toExpiry(expiresIn: number | undefined, now: () => number): number {
  return now() + (expiresIn ?? 3600) * 1000 - EXPIRY_SKEW_MS;
}

/** Wait for the local redirect, racing an optional manual-paste input. */
async function awaitAuthInput(
  server: CallbackServer,
  callbacks: LoginCallbacks,
): Promise<string | null> {
  if (callbacks.onManualCodeInput === undefined) return server.wait();
  let manualInput: string | undefined;
  let manualError: Error | undefined;
  const manualPromise = callbacks
    .onManualCodeInput()
    .then((input) => {
      manualInput = input;
      return server.cancel();
    })
    .catch((error: unknown) => {
      manualError = error instanceof Error ? error : new Error(String(error));
      server.cancel();
    });
  const fromCallback = await server.wait();
  if (manualError !== undefined) throw manualError;
  if (fromCallback !== null) return fromCallback;
  if (manualInput !== undefined) return manualInput;
  await manualPromise;
  if (manualError !== undefined) throw manualError;
  return manualInput ?? null;
}

/** Run the full browser/paste login and exchange the code for tokens. */
export async function loginAnthropic(
  callbacks: LoginCallbacks,
  transport: AuthTransport = {},
): Promise<AnthropicCredentials> {
  const resolved = resolveTransport(transport);
  ensureClaudeCodeSymlink(resolved.home);

  const verifier = resolved.random(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = resolved.random(16).toString("hex");

  let redirectUri = REDIRECT_URI;
  let authInput: string | null = null;

  let server: CallbackServer | undefined;
  try {
    server = await resolved.openCallbackServer(state);
  } catch {
    server = undefined; // Port busy etc.; fall back to the hosted callback page.
  }
  if (server !== undefined) {
    redirectUri = server.redirectUri;
    callbacks.onAuth({
      url: makeAuthorizeUrl(challenge, state, redirectUri),
      instructions:
        "Complete the login in your browser. On another machine, paste the final redirect URL here instead.",
    });
    authInput = await awaitAuthInput(server, callbacks);
  }
  if (authInput === null) {
    redirectUri = REDIRECT_URI;
    callbacks.onAuth({
      url: makeAuthorizeUrl(challenge, state, redirectUri),
      instructions: "Sign in with Claude, then paste the callback URL or the code#state value.",
    });
    authInput = await callbacks.onPrompt({ message: "Paste the callback URL or code#state:" });
  }

  const parsed = parseAuthInput(authInput);
  if (parsed === undefined) {
    throw new Error("Could not parse the authorization callback input.");
  }
  if (parsed.state !== state) {
    throw new Error("OAuth state mismatch — aborting login.");
  }

  const response = await fetchWithRetry(
    resolved,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        code: parsed.code,
        state: parsed.state,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
      ...(callbacks.signal !== undefined ? { signal: callbacks.signal } : {}),
    },
    "Anthropic token exchange",
  );
  const token = await readTokenResponse(response, "Anthropic token exchange");
  if (token.refresh === undefined) {
    throw new Error("Anthropic token exchange: token response missing refresh_token");
  }
  const credentials: AnthropicCredentials = {
    access: token.access,
    refresh: token.refresh,
    expires: toExpiry(token.expiresIn, resolved.now),
  };
  resolved.persist(credentials);
  return credentials;
}

/**
 * Exchange the refresh token for fresh credentials (rotating refresh kept).
 * On failure with a still-valid access token, returns the old credentials with
 * a short grace expiry so Pi retries the refresh soon instead of failing.
 */
export async function refreshAnthropicToken(
  credentials: AnthropicCredentials,
  transport: AuthTransport = {},
): Promise<AnthropicCredentials> {
  const resolved = resolveTransport(transport);
  let response: Response;
  try {
    response = await fetchWithRetry(
      resolved,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          client_id: CLIENT_ID,
          refresh_token: credentials.refresh,
        }),
      },
      "Anthropic token refresh",
    );
  } catch (error) {
    if (credentials.expires > resolved.now()) {
      return { ...credentials, expires: resolved.now() + REFRESH_GRACE_MS };
    }
    throw error instanceof Error ? error : new Error(String(error));
  }
  const token = await readTokenResponse(response, "Anthropic token refresh");
  const next: AnthropicCredentials = {
    access: token.access,
    refresh: token.refresh ?? credentials.refresh,
    expires: toExpiry(token.expiresIn, resolved.now),
  };
  resolved.persist(next);
  return next;
}

/** Default callback capture: one-shot loopback HTTP server (Claude Code's port). */
function openLoopbackServer(state: string): Promise<CallbackServer> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let completeWait: ((value: string | null) => void) | undefined;
    const wait = new Promise<string | null>((innerResolve) => {
      completeWait = innerResolve;
    });
    const finish = (value: string | null): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      completeWait?.(value);
      if (server.listening) {
        server.closeAllConnections();
        server.close();
      }
    };

    server.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      if (url.pathname !== "/callback") {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }
      const code = url.searchParams.get("code");
      const gotState = url.searchParams.get("state");
      if (code === null || gotState === null) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Missing code or state");
        return;
      }
      if (gotState !== state) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Invalid state");
        finish(null);
        return;
      }
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
      response.end(
        '<!doctype html><html><head><meta charset="utf-8" /><title>Authorization complete</title></head>' +
          "<body><h1>Authorization complete</h1><p>You can close this window and return to Pi.</p></body></html>",
      );
      finish(url.toString());
    });
    server.once("error", reject);
    server.listen(CALLBACK_PORT, CALLBACK_HOST, () => {
      timer = setTimeout(() => finish(null), CALLBACK_TIMEOUT_MS);
      timer.unref();
      resolve({
        redirectUri: `http://localhost:${CALLBACK_PORT}/callback`,
        wait: () => wait,
        cancel: () => finish(null),
      });
    });
  });
}
