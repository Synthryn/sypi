/**
 * Anthropic Claude Pro/Max OAuth — jardopi owns the full flow (T-039).
 *
 * Authorization-code + PKCE against Anthropic's official Claude Code client
 * (client id, endpoints, scopes and token-request shape copied verbatim from
 * the first-party flow — L6: every request presents as the official client,
 * never as jardopi). The browser redirect is captured on a local loopback
 * server with a manual paste fallback for SSH/headless use. All transport is
 * injectable so tests run fully offline. Tokens are persisted to the jardopi
 * token store (0600) and returned to Pi for its own auth bookkeeping; they are
 * never logged.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { saveTokens, type AnthropicCredentials } from "./store.ts";

/** Anthropic's official Claude Code OAuth client id (L6 — never jardopi's). */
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
 * Last-resort Claude Code version, used only when the installed client can't be
 * queried at runtime. Pinned so the L6 identity still presents a plausible
 * version offline — deliberately a fallback, never the primary source: a frozen
 * literal drifts stale (this one read 2.1.97 while the real client had shipped
 * 2.1.2xx), which is exactly what runtime resolution fixes.
 */
export const CLAUDE_CODE_VERSION_FALLBACK = "2.1.97";

/** Resolves the Claude Code version at runtime; `undefined` when unavailable. */
export type VersionResolver = () => string | undefined;

/**
 * Where the runtime version comes from: the locally-installed Claude Code, via
 * `claude --version` (output like "2.1.211 (Claude Code)"). We present as
 * exactly the client on this machine (L6) rather than a version that drifts
 * behind a hardcoded string. Returns `undefined` — so callers fall back to
 * CLAUDE_CODE_VERSION_FALLBACK — when Claude Code isn't on PATH, the call
 * fails/times out, or the output carries no semver. No env vars are consulted.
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
    // Claude Code not installed / not on PATH — the pinned fallback covers it.
    return undefined;
  }
}

/** Compose the `claude-code/<version>` UA from a resolver (pure; no caching). */
export function computeUserAgent(resolve: VersionResolver): string {
  return `claude-code/${resolve() ?? CLAUDE_CODE_VERSION_FALLBACK}`;
}

let cachedUserAgent: string | undefined;

/**
 * The exact User-Agent Claude Code presents on OAuth requests (L6),
 * `claude-code/<version>`. The version is resolved once from the installed
 * Claude Code (resolveClaudeCodeVersion) and memoized, so every request reuses
 * the same value; `jardopi` never appears.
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
    // Cosmetic first-party shim only — never block login on it.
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
    // Not a URL — fall through to the other formats.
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
      server.cancel();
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

/**
 * Run the full browser/paste login and exchange the code for tokens.
 * Persists to the jardopi token store and returns Pi-compatible credentials.
 */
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
    server = undefined; // Port busy etc. — fall back to the hosted callback page.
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
