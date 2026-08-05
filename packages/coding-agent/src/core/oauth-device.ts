/**
 * sypi-core/oauth-device — RFC-8628 device-authorization flow. Prints the
 * user code + verification URL via callback so it works headless/SSH.
 */

export class OAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
  }
}

export interface OAuthTokens {
  access: string;
  refresh?: string;
  /** Epoch ms when the access token expires. */
  expires?: number;
}

export interface DeviceCodeInfo {
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
}

export interface DeviceLoginConfig {
  /** RFC-8628 device_authorization_endpoint. */
  deviceAuthUrl: string;
  /** token_endpoint. */
  tokenUrl: string;
  clientId: string;
  scopes?: string[];
  /** Called once with the code + URL to show the user. */
  onCode?: (info: DeviceCodeInfo) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface TokenEndpointConfig {
  fetchImpl: typeof fetch;
  tokenUrl: string;
  now: () => number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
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

function toTokens(body: Record<string, unknown>, config: TokenEndpointConfig): OAuthTokens {
  const access = str(body, "access_token");
  if (access === undefined)
    throw new OAuthError("invalid_response", "token response missing access_token");
  const tokens: OAuthTokens = { access };
  const refresh = str(body, "refresh_token");
  if (refresh !== undefined) tokens.refresh = refresh;
  const expiresIn = num(body, "expires_in");
  if (expiresIn !== undefined) tokens.expires = config.now() + expiresIn * 1000;
  return tokens;
}

export async function deviceLogin(config: DeviceLoginConfig): Promise<OAuthTokens> {
  const fetchImpl = config.fetchImpl ?? fetch;
  const sleep = config.sleep ?? defaultSleep;
  const now = config.now ?? Date.now;

  const start = await postForm(
    fetchImpl,
    config.deviceAuthUrl,
    {
      client_id: config.clientId,
      ...(config.scopes !== undefined && config.scopes.length > 0
        ? { scope: config.scopes.join(" ") }
        : {}),
    },
    TOKEN_REQUEST_TIMEOUT_MS,
  );
  if (start.status !== 200) {
    throw new OAuthError(
      str(start.body, "error") ?? "device_auth_failed",
      `device authorization failed (HTTP ${start.status})`,
    );
  }
  const deviceCode = str(start.body, "device_code");
  const userCode = str(start.body, "user_code");
  const verificationUri =
    str(start.body, "verification_uri") ?? str(start.body, "verification_url");
  if (deviceCode === undefined || userCode === undefined || verificationUri === undefined) {
    throw new OAuthError("invalid_response", "device authorization response missing fields");
  }
  const info: DeviceCodeInfo = { userCode, verificationUri };
  const complete = str(start.body, "verification_uri_complete");
  if (complete !== undefined) info.verificationUriComplete = complete;
  config.onCode?.(info);

  let intervalSeconds = num(start.body, "interval") ?? 5;
  const expiresIn = num(start.body, "expires_in") ?? 900;
  const deadline = now() + expiresIn * 1000;

  while (now() < deadline) {
    await sleep(intervalSeconds * 1000);
    if (now() >= deadline) break;
    const poll = await postForm(
      fetchImpl,
      config.tokenUrl,
      {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: config.clientId,
      },
      TOKEN_REQUEST_TIMEOUT_MS,
    );
    if (poll.status === 200) {
      return toTokens(poll.body, { fetchImpl, tokenUrl: config.tokenUrl, now });
    }
    const error = str(poll.body, "error") ?? "unknown_error";
    if (error === "authorization_pending") continue;
    if (error === "slow_down") {
      intervalSeconds += 5;
      continue;
    }
    throw new OAuthError(
      error,
      str(poll.body, "error_description") ?? `token poll failed: ${error}`,
    );
  }
  throw new OAuthError("expired_token", "device code expired before authorization");
}

export interface RefreshConfig {
  tokenUrl: string;
  clientId: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Request timeout so a stalled token endpoint fails the refresh (default 30s). */
  timeoutMs?: number;
}

export async function refreshTokens(config: RefreshConfig): Promise<OAuthTokens> {
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  const response = await postForm(
    fetchImpl,
    config.tokenUrl,
    {
      grant_type: "refresh_token",
      refresh_token: config.refreshToken,
      client_id: config.clientId,
    },
    config.timeoutMs ?? TOKEN_REQUEST_TIMEOUT_MS,
  );
  if (response.status !== 200) {
    throw new OAuthError(
      str(response.body, "error") ?? "refresh_failed",
      `token refresh failed (HTTP ${response.status})`,
    );
  }
  const tokens = toTokens(response.body, { fetchImpl, tokenUrl: config.tokenUrl, now });
  return tokens.refresh === undefined ? { ...tokens, refresh: config.refreshToken } : tokens;
}
