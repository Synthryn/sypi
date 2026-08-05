/**
 * sypi-core/oauth-code — RFC-6749 authorization-code flow with PKCE, for
 * providers that only offer the browser grant. Redirect is captured by a local
 * loopback HTTP server, or pasted back by hand when no browser can reach it
 * (both injectable, so tests run fully offline).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { OAuthError, type OAuthTokens } from "./oauth-device.ts";

/**
 * Loopback redirect on an ephemeral port, for clients that bind a fresh port
 * per login rather than a registered fixed one. The port is discovered by
 * binding zero and releasing, so the value can be put in the authorize URL
 * before the waiter binds it for real — a fixed port would instead fail login
 * outright whenever something else already holds it.
 */
export function loopbackRedirectUri(path: string, hostname = "127.0.0.1"): Promise<string> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", (error) => {
      reject(
        new OAuthError("callback_server", `could not reserve a loopback port: ${error.message}`),
      );
    });
    probe.listen(0, hostname, () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close();
        reject(new OAuthError("callback_server", "loopback port reservation reported no address"));
        return;
      }
      const { port } = address;
      probe.close(() => {
        resolve(`http://${hostname}:${port}${path}`);
      });
    });
  });
}

export interface AuthCodeCallbackResult {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

/** Waits for the browser redirect carrying the authorization code. */
export type AuthCodeCallbackWaiter = (
  redirectUri: string,
  expectedState: string,
) => Promise<AuthCodeCallbackResult>;

/**
 * Collects the authorization code by hand, for a machine whose browser cannot
 * reach the loopback redirect. Shaped like the host's login prompt callback so a
 * caller passes that straight through; anything but a string back means the host
 * has no input surface, leaving the loopback the only way to finish.
 */
export type AuthCodePasteReader = (prompt: { message: string }) => Promise<string> | string | void;

export interface AuthCodeLoginConfig {
  /** authorization_endpoint (browser consent page). */
  authUrl: string;
  /** token_endpoint. */
  tokenUrl: string;
  clientId: string;
  /** Only for providers that refuse public PKCE clients. */
  clientSecret?: string;
  scopes?: string[];
  /** Must be registered on the OAuth app, e.g. http://localhost:8976/callback. */
  redirectUri: string;
  /** Provider-specific query params for the authorize URL (e.g. audience). */
  extraAuthParams?: Record<string, string>;
  /** Provider-specific form params for the token exchange (e.g. RFC 8707
   * `resource` — required in BOTH the authorization and token requests). */
  extraTokenParams?: Record<string, string>;
  /** Called once with the authorize URL to show the user. */
  onAuthUrl: (url: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  random?: (size: number) => Buffer;
  waitForCallback?: AuthCodeCallbackWaiter;
  /** Paste fallback for a login with no browser on this machine — a headless box,
   * an SSH session, a container. Raced against the loopback capture, so a
   * redirect that does arrive still finishes the login with nothing typed. */
  promptForCode?: AuthCodePasteReader;
  /** Loopback-server timeout (default 5 minutes). */
  timeoutMs?: number;
}

/** Bound on every token-endpoint request, matching the extension-oauth-host
 *  precedent. A refresh runs under the per-provider credential modify lock, so
 *  an unbounded stall here would freeze every request for that provider. */
const TOKEN_REQUEST_TIMEOUT_MS = 30_000;

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  form: Record<string, string>,
  timeoutMs: number,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new OAuthError("timeout", `token request timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
  });
  let response: Response;
  try {
    response = await Promise.race([
      fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
        signal: controller.signal,
      }),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  const body: unknown = await response.json().catch(() => ({}));
  return {
    status: response.status,
    body: typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {},
  };
}

function str(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function num(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" ? value : undefined;
}

function toTokens(body: Record<string, unknown>, now: () => number): OAuthTokens {
  const access = str(body, "access_token");
  if (access === undefined)
    throw new OAuthError("invalid_response", "token response missing access_token");
  const tokens: OAuthTokens = { access };
  const refresh = str(body, "refresh_token");
  if (refresh !== undefined) tokens.refresh = refresh;
  const expiresIn = num(body, "expires_in");
  if (expiresIn !== undefined) tokens.expires = now() + expiresIn * 1000;
  return tokens;
}

const PASTE_PROMPT =
  "paste the authorization code, or the full redirect url your browser landed on";

const CALLBACK_PARAMS = ["code", "state", "error", "error_description"] as const;

function callbackFromParams(params: URLSearchParams): AuthCodeCallbackResult {
  const result: AuthCodeCallbackResult = {};
  const code = params.get("code");
  if (code !== null) result.code = code;
  const state = params.get("state");
  if (state !== null) result.state = state;
  const error = params.get("error");
  if (error !== null) result.error = error;
  const description = params.get("error_description");
  if (description !== null) result.errorDescription = description;
  return result;
}

/** A pasted value counts as a redirect only when it parses and carries at least
 *  one callback param, so a bare code is never read as a URL with a scheme. */
function asRedirectUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    return CALLBACK_PARAMS.some((name) => url.searchParams.has(name)) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Never settles, so an absent arm of a race cannot decide it. */
function neverSettles<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

async function readPastedCallback(
  prompt: AuthCodePasteReader,
  expectedState: string,
): Promise<AuthCodeCallbackResult> {
  const answer = await prompt({ message: PASTE_PROMPT });
  if (typeof answer !== "string") return neverSettles();
  const pasted = answer.trim();
  if (pasted === "") {
    throw new OAuthError(
      "no_code",
      "no authorization code pasted - paste the code or the full redirect url from the browser",
    );
  }
  const url = asRedirectUrl(pasted);
  const result: AuthCodeCallbackResult =
    url === undefined ? { code: pasted } : callbackFromParams(url.searchParams);
  // A bare pasted code carries no state. This running login is already the
  // binding that state stands in for, so adopt the value it expects.
  if (result.state === undefined && result.error === undefined) result.state = expectedState;
  return result;
}

/** Waiter that completes the flow from a code or redirect URL the user pastes. */
export function pastedCallbackWaiter(prompt: AuthCodePasteReader): AuthCodeCallbackWaiter {
  return (_redirectUri, expectedState) => readPastedCallback(prompt, expectedState);
}

/** A one-shot loopback HTTP server on the redirect URI. */
function waitOnLoopback(
  redirectUri: string,
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<AuthCodeCallbackResult> {
  const target = new URL(redirectUri);
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      if (url.pathname !== target.pathname) {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.setHeader("Content-Type", "text/html");
      response.end("<html><body>Login complete — you can close this tab.</body></html>");
      clearTimeout(timer);
      server.close();
      resolve(callbackFromParams(url.searchParams));
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new OAuthError("timeout", "no OAuth redirect received before timeout"));
    }, timeoutMs);
    timer.unref();
    server.on("error", (error) => {
      clearTimeout(timer);
      reject(new OAuthError("callback_server", `loopback server failed: ${error.message}`));
    });
    cancel?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        server.close();
        reject(new OAuthError("cancelled", "loopback capture cancelled"));
      },
      { once: true },
    );
    server.listen(target.port === "" ? 80 : Number(target.port), target.hostname);
  });
}

/** Races the loopback capture against a pasted redirect. A loopback failure — an
 *  unbindable port in a container, or the timeout — never decides the login by
 *  itself, because those are the machines the paste path exists for. */
async function waitForFirstCallback(
  redirectUri: string,
  expectedState: string,
  timeoutMs: number,
  prompt: AuthCodePasteReader,
): Promise<AuthCodeCallbackResult> {
  const cancelLoopback = new AbortController();
  const loopback = waitOnLoopback(redirectUri, timeoutMs, cancelLoopback.signal);
  const pasted = readPastedCallback(prompt, expectedState);
  try {
    return await Promise.race([loopback.catch(() => pasted), pasted]);
  } finally {
    cancelLoopback.abort();
  }
}

function defaultWaiter(config: AuthCodeLoginConfig): AuthCodeCallbackWaiter {
  const timeoutMs = config.timeoutMs ?? 300_000;
  const prompt = config.promptForCode;
  if (prompt === undefined) return (uri) => waitOnLoopback(uri, timeoutMs);
  return (uri, expectedState) => waitForFirstCallback(uri, expectedState, timeoutMs, prompt);
}

export async function authCodeLogin(config: AuthCodeLoginConfig): Promise<OAuthTokens> {
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  const random = config.random ?? randomBytes;

  const verifier = random(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = random(16).toString("base64url");

  const authorize = new URL(config.authUrl);
  authorize.searchParams.set("client_id", config.clientId);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("redirect_uri", config.redirectUri);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  if (config.scopes !== undefined && config.scopes.length > 0) {
    authorize.searchParams.set("scope", config.scopes.join(" "));
  }
  for (const [key, value] of Object.entries(config.extraAuthParams ?? {})) {
    authorize.searchParams.set(key, value);
  }

  const wait = config.waitForCallback ?? defaultWaiter(config);
  const pending = wait(config.redirectUri, state);
  config.onAuthUrl(authorize.toString());
  const callback = await pending;

  if (callback.error !== undefined) {
    throw new OAuthError(
      callback.error,
      callback.errorDescription ?? `authorization failed: ${callback.error}`,
    );
  }
  if (callback.code === undefined) {
    throw new OAuthError("invalid_response", "OAuth redirect missing authorization code");
  }
  if (callback.state !== state) {
    throw new OAuthError("state_mismatch", "OAuth state mismatch — aborting login");
  }

  const exchange = await postForm(
    fetchImpl,
    config.tokenUrl,
    {
      grant_type: "authorization_code",
      client_id: config.clientId,
      code: callback.code,
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
      ...(config.clientSecret !== undefined ? { client_secret: config.clientSecret } : {}),
      ...config.extraTokenParams,
    },
    TOKEN_REQUEST_TIMEOUT_MS,
  );
  if (exchange.status !== 200) {
    throw new OAuthError(
      str(exchange.body, "error") ?? "token_exchange_failed",
      str(exchange.body, "error_description") ?? `token exchange failed (HTTP ${exchange.status})`,
    );
  }
  return toTokens(exchange.body, now);
}

export interface AuthCodeRefreshConfig {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  /** Provider-specific form params (e.g. RFC 8707 `resource`) — the refresh is
   * a token request too, so the audience binding must be re-stated. */
  extraTokenParams?: Record<string, string>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Request timeout so a stalled token endpoint fails the refresh (default 30s). */
  timeoutMs?: number;
}

/** Exchange a refresh token for fresh tokens (rotating refresh supported). */
export async function refreshAuthCodeTokens(config: AuthCodeRefreshConfig): Promise<OAuthTokens> {
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  const response = await postForm(
    fetchImpl,
    config.tokenUrl,
    {
      grant_type: "refresh_token",
      refresh_token: config.refreshToken,
      client_id: config.clientId,
      ...(config.clientSecret !== undefined ? { client_secret: config.clientSecret } : {}),
      ...config.extraTokenParams,
    },
    config.timeoutMs ?? TOKEN_REQUEST_TIMEOUT_MS,
  );
  if (response.status !== 200) {
    throw new OAuthError(
      str(response.body, "error") ?? "refresh_failed",
      str(response.body, "error_description") ?? `token refresh failed (HTTP ${response.status})`,
    );
  }
  const tokens = toTokens(response.body, now);
  return tokens.refresh === undefined ? { ...tokens, refresh: config.refreshToken } : tokens;
}
