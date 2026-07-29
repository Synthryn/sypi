/**
 * sypi-core/oauth-code — RFC-6749 authorization-code flow with PKCE, for
 * providers that only offer the browser grant. Redirect is captured by a
 * local loopback HTTP server (injectable, so tests run fully offline).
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
  /** Loopback-server timeout (default 5 minutes). */
  timeoutMs?: number;
}

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  form: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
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

/** Default waiter: a one-shot loopback HTTP server on the redirect URI. */
function waitOnLoopback(redirectUri: string, timeoutMs: number): Promise<AuthCodeCallbackResult> {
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
      const result: AuthCodeCallbackResult = {};
      const code = url.searchParams.get("code");
      if (code !== null) result.code = code;
      const state = url.searchParams.get("state");
      if (state !== null) result.state = state;
      const error = url.searchParams.get("error");
      if (error !== null) result.error = error;
      const description = url.searchParams.get("error_description");
      if (description !== null) result.errorDescription = description;
      clearTimeout(timer);
      server.close();
      resolve(result);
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
    server.listen(target.port === "" ? 80 : Number(target.port), target.hostname);
  });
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

  const wait =
    config.waitForCallback ?? ((uri) => waitOnLoopback(uri, config.timeoutMs ?? 300_000));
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

  const exchange = await postForm(fetchImpl, config.tokenUrl, {
    grant_type: "authorization_code",
    client_id: config.clientId,
    code: callback.code,
    redirect_uri: config.redirectUri,
    code_verifier: verifier,
    ...(config.clientSecret !== undefined ? { client_secret: config.clientSecret } : {}),
    ...config.extraTokenParams,
  });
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
}

/** Exchange a refresh token for fresh tokens (rotating refresh supported). */
export async function refreshAuthCodeTokens(config: AuthCodeRefreshConfig): Promise<OAuthTokens> {
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  const response = await postForm(fetchImpl, config.tokenUrl, {
    grant_type: "refresh_token",
    refresh_token: config.refreshToken,
    client_id: config.clientId,
    ...(config.clientSecret !== undefined ? { client_secret: config.clientSecret } : {}),
    ...config.extraTokenParams,
  });
  if (response.status !== 200) {
    throw new OAuthError(
      str(response.body, "error") ?? "refresh_failed",
      str(response.body, "error_description") ?? `token refresh failed (HTTP ${response.status})`,
    );
  }
  const tokens = toTokens(response.body, now);
  return tokens.refresh === undefined ? { ...tokens, refresh: config.refreshToken } : tokens;
}
