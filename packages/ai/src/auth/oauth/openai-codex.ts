/**
 * OpenAI Codex (ChatGPT OAuth) flow
 *
 * NOTE: This module uses Node.js crypto and http for the OAuth callback.
 * It is only intended for CLI use, not browser environments.
 */

// NEVER convert to top-level imports - breaks browser/Vite builds
import type { AuthInteraction, OAuthAuth, OAuthCredential } from "../types.ts";
import { pollOAuthDeviceCodeFlow } from "./device-code.ts";
import { oauthError } from "./error.ts";
import { getCallbackHost, isLoopbackRequestHost } from "./loopback.ts";
import { oauthErrorHtml, oauthSuccessHtml } from "./oauth-page.ts";
import { generatePKCE } from "./pkce.ts";
import { SYPI_PROVIDER_USER_AGENT } from "../../provider-identity.ts";

type NodeOAuthModules = {
  // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
  randomBytes: typeof import("node:crypto").randomBytes;
  // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
  http: typeof import("node:http");
};

let nodeOAuthModulesPromise: Promise<NodeOAuthModules> | undefined;

async function loadNodeOAuthModules(): Promise<NodeOAuthModules> {
  if (typeof process === "undefined" || (!process.versions?.node && !process.versions?.bun)) {
    throw new Error("OpenAI Codex OAuth is only available in Node.js environments");
  }
  nodeOAuthModulesPromise ??= Promise.all([import("node:crypto"), import("node:http")]).then(
    ([cryptoModule, http]) => ({ randomBytes: cryptoModule.randomBytes, http }),
  );
  try {
    return await nodeOAuthModulesPromise;
  } catch (error) {
    nodeOAuthModulesPromise = undefined;
    throw new Error("OpenAI Codex OAuth could not load Node.js authentication support", {
      cause: error,
    });
  }
}

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const AUTH_BASE_URL = "https://auth.openai.com";
const AUTHORIZE_URL = `${AUTH_BASE_URL}/oauth/authorize`;
const TOKEN_URL = `${AUTH_BASE_URL}/oauth/token`;
const REDIRECT_URI = "http://localhost:1455/auth/callback";
const DEVICE_USER_CODE_URL = `${AUTH_BASE_URL}/api/accounts/deviceauth/usercode`;
const DEVICE_TOKEN_URL = `${AUTH_BASE_URL}/api/accounts/deviceauth/token`;
const DEVICE_VERIFICATION_URI = `${AUTH_BASE_URL}/codex/device`;
const DEVICE_REDIRECT_URI = `${AUTH_BASE_URL}/deviceauth/callback`;
const DEVICE_CODE_TIMEOUT_SECONDS = 15 * 60;
const OPENAI_CODEX_BROWSER_LOGIN_METHOD = "browser";
const OPENAI_CODEX_DEVICE_CODE_LOGIN_METHOD = "device_code";
const SCOPE = "openid profile email offline_access api.connectors.read api.connectors.invoke";
const JWT_CLAIM_PATH = "https://api.openai.com/auth";

type OAuthToken = { access: string; refresh: string; expires: number; idToken?: string };
type TokenOperation = "exchange" | "refresh";

type DeviceAuthInfo = {
  deviceAuthId: string;
  userCode: string;
  intervalSeconds: number;
};

type DeviceTokenSuccess = {
  authorizationCode: string;
  codeVerifier: string;
};

type JwtPayload = {
  [JWT_CLAIM_PATH]?: {
    chatgpt_account_id?: unknown;
  };
  chatgpt_account_id?: unknown;
  exp?: unknown;
  [key: string]: unknown;
};

function createState(randomBytes: NodeOAuthModules["randomBytes"]): string {
  return randomBytes(16).toString("hex");
}

type AuthorizationInput = { code?: string; state?: string; error?: string };

function authorizationInputFromParams(params: URLSearchParams): AuthorizationInput {
  return {
    code: params.get("code") ?? undefined,
    state: params.get("state") ?? undefined,
    error: params.get("error") ?? undefined,
  };
}

function parseAuthorizationInput(input: string): AuthorizationInput {
  const value = input.trim();
  if (!value) return {};

  try {
    return authorizationInputFromParams(new URL(value).searchParams);
  } catch {
    // not a URL
  }

  if (value.includes("#")) {
    const [code, state] = value.split("#", 2);
    return { code, state };
  }

  if (value.includes("code=")) {
    return authorizationInputFromParams(new URLSearchParams(value));
  }

  if (value.includes("error=")) {
    return authorizationInputFromParams(new URLSearchParams(value));
  }

  return { code: value };
}

function authorizationCallbackError(error: string): Error {
  const safeError = /^[A-Za-z0-9._~-]{1,128}$/.test(error) ? error : "unknown_error";
  return oauthError(`OpenAI Codex authorization failed: ${safeError}`);
}

function authorizationCodeFromInput(input: string, expectedState: string): string | undefined {
  const parsed = parseAuthorizationInput(input);
  if (parsed.state && parsed.state !== expectedState) throw new Error("State mismatch");
  if (parsed.error) throw authorizationCallbackError(parsed.error);
  return parsed.code;
}

function decodeJwt(token: string): JwtPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payload = parts[1] ?? "";
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(`${normalized}${"=".repeat((4 - (normalized.length % 4)) % 4)}`);
    return JSON.parse(decoded) as JwtPayload;
  } catch {
    return null;
  }
}

async function fetchWithLoginCancellation(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (init.signal?.aborted) {
      throw new Error("Login cancelled", { cause: error });
    }
    throw error;
  }
}

async function readTokenResponse(
  response: Response,
  operation: TokenOperation,
  fallbackRefresh?: string,
): Promise<OAuthToken> {
  if (!response.ok) {
    await response.body?.cancel();
    throw oauthError(`OpenAI Codex token ${operation} failed`, response.status);
  }

  const rawJson = await response.json();
  const json = rawJson as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    id_token?: string;
  } | null;
  const access = json?.access_token;
  const refresh = json?.refresh_token || fallbackRefresh;
  const accessExpiry = decodeJwt(access ?? "")?.exp;
  const expires =
    typeof json?.expires_in === "number" && Number.isFinite(json.expires_in) && json.expires_in > 0
      ? Date.now() + json.expires_in * 1000
      : typeof accessExpiry === "number" && Number.isFinite(accessExpiry) && accessExpiry > 0
        ? accessExpiry * 1000
        : undefined;
  if (!access || !refresh || expires === undefined) {
    throw oauthError(`OpenAI Codex token ${operation} response missing fields`);
  }

  return {
    access,
    refresh,
    expires,
    ...(typeof json.id_token === "string" && json.id_token !== ""
      ? { idToken: json.id_token }
      : {}),
  };
}

async function exchangeAuthorizationCode(
  code: string,
  verifier: string,
  redirectUri: string = REDIRECT_URI,
  signal?: AbortSignal,
): Promise<OAuthToken> {
  const response = await fetchWithLoginCancellation(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
    signal,
  });

  return readTokenResponse(response, "exchange");
}

async function refreshAccessToken(
  credential: OAuthCredential,
  signal?: AbortSignal,
): Promise<OAuthToken> {
  let response: Response;
  try {
    response = await fetchWithLoginCancellation(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: credential.refresh,
        client_id: CLIENT_ID,
      }),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw oauthError("OpenAI Codex token refresh request failed");
  }

  return readTokenResponse(response, "refresh", credential.refresh);
}

async function startOpenAICodexDeviceAuth(signal?: AbortSignal): Promise<DeviceAuthInfo> {
  const response = await fetchWithLoginCancellation(DEVICE_USER_CODE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID }),
    signal,
  });

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(
        "OpenAI Codex device code login is not enabled for this server. Use browser login or verify the server URL.",
      );
    }
    await response.body?.cancel();
    throw oauthError("OpenAI Codex device code request failed", response.status);
  }

  const rawJson = await response.json();
  const json = rawJson as {
    device_auth_id?: string;
    user_code?: string;
    usercode?: string;
    interval?: number | string;
  } | null;
  const userCode = json?.user_code ?? json?.usercode;
  const intervalSeconds =
    typeof json?.interval === "string" ? Number(json.interval.trim()) : json?.interval;
  if (
    !json?.device_auth_id ||
    !userCode ||
    typeof intervalSeconds !== "number" ||
    !Number.isFinite(intervalSeconds) ||
    intervalSeconds < 0
  ) {
    throw oauthError("Invalid OpenAI Codex device code response");
  }

  return {
    deviceAuthId: json.device_auth_id,
    userCode,
    intervalSeconds,
  };
}

async function pollOpenAICodexDeviceAuth(
  device: DeviceAuthInfo,
  signal?: AbortSignal,
): Promise<DeviceTokenSuccess> {
  return pollOAuthDeviceCodeFlow<DeviceTokenSuccess>({
    intervalSeconds: device.intervalSeconds,
    expiresInSeconds: DEVICE_CODE_TIMEOUT_SECONDS,
    signal,
    poll: async () => {
      const response = await fetchWithLoginCancellation(DEVICE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_auth_id: device.deviceAuthId,
          user_code: device.userCode,
        }),
        signal,
      });

      if (response.ok) {
        const rawJson = await response.json();
        const json = rawJson as { authorization_code?: string; code_verifier?: string } | null;
        if (!json?.authorization_code || !json.code_verifier) {
          return {
            status: "failed",
            message: oauthError("Invalid OpenAI Codex device auth token response").message,
          };
        }
        return {
          status: "complete",
          value: { authorizationCode: json.authorization_code, codeVerifier: json.code_verifier },
        };
      }

      if (response.status === 403 || response.status === 404) {
        return { status: "pending" };
      }

      const responseBody = await response.text().catch(() => "");
      let errorCode: unknown;
      try {
        const json = JSON.parse(responseBody) as { error?: string | { code?: string } } | null;
        const error = json?.error;
        errorCode = typeof error === "object" ? error?.code : error;
      } catch {}

      if (errorCode === "deviceauth_authorization_pending") {
        return { status: "pending" };
      }
      if (errorCode === "slow_down") {
        return { status: "slow_down" };
      }

      return {
        status: "failed",
        message: oauthError("OpenAI Codex device auth failed", response.status).message,
      };
    },
  });
}

async function createAuthorizationFlow(
  randomBytes: NodeOAuthModules["randomBytes"],
  originator: string = SYPI_PROVIDER_USER_AGENT,
): Promise<{ verifier: string; state: string; url: string }> {
  const { verifier, challenge } = await generatePKCE();
  const state = createState(randomBytes);

  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("scope", SCOPE);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("id_token_add_organizations", "true");
  url.searchParams.set("codex_cli_simplified_flow", "true");
  url.searchParams.set("originator", originator);

  return { verifier, state, url: url.toString() };
}

type OAuthCallbackResult = { type: "code"; code: string } | { type: "error"; error: string };

type OAuthServerInfo = {
  close: () => void;
  cancelWait: () => void;
  waitForCode: () => Promise<OAuthCallbackResult | null>;
};

function startLocalOAuthServer(
  state: string,
  http: NodeOAuthModules["http"],
): Promise<OAuthServerInfo> {
  let settleWait: ((value: OAuthCallbackResult | null) => void) | undefined;
  const waitForCodePromise = new Promise<OAuthCallbackResult | null>((resolve) => {
    let settled = false;
    settleWait = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
  });

  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || "", "http://localhost");
      if (url.pathname !== "/auth/callback") {
        res.statusCode = 404;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(oauthErrorHtml("Callback route not found."));
        return;
      }
      if (!isLoopbackRequestHost(req.headers.host)) {
        res.statusCode = 403;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(oauthErrorHtml("Callback host not allowed."));
        return;
      }
      if (url.searchParams.get("state") !== state) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(oauthErrorHtml("State mismatch."));
        return;
      }
      const callbackError = url.searchParams.get("error");
      if (callbackError) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(oauthErrorHtml("OpenAI authorization failed. Return to SyPi and try again."));
        settleWait?.({ type: "error", error: callbackError });
        return;
      }
      const code = url.searchParams.get("code");
      if (!code) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(oauthErrorHtml("Missing authorization code."));
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(oauthSuccessHtml("OpenAI authentication completed. You can close this window."));
      settleWait?.({ type: "code", code });
    } catch {
      res.statusCode = 500;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(oauthErrorHtml("Internal error while processing OAuth callback."));
    }
  });

  return new Promise((resolve) => {
    server
      .listen(1455, getCallbackHost(), () => {
        resolve({
          close: () => server.close(),
          cancelWait: () => {
            settleWait?.(null);
          },
          waitForCode: () => waitForCodePromise,
        });
      })
      .on("error", (_err: NodeJS.ErrnoException) => {
        settleWait?.(null);
        resolve({
          close: () => {
            try {
              server.close();
            } catch {
              // ignore
            }
          },
          cancelWait: () => {},
          waitForCode: async () => null,
        });
      });
  });
}

function getAccountId(accessToken: string): string | null {
  const payload = decodeJwt(accessToken);
  const auth = payload?.[JWT_CLAIM_PATH];
  const accountId = auth?.chatgpt_account_id ?? payload?.chatgpt_account_id;
  return typeof accountId === "string" && accountId.length > 0 ? accountId : null;
}

function credentialsFromToken(token: OAuthToken, fallbackAccountId?: string): OAuthCredential {
  const accountId =
    (token.idToken ? getAccountId(token.idToken) : null) ??
    getAccountId(token.access) ??
    fallbackAccountId;
  if (!accountId) {
    throw new Error("Failed to extract accountId from token");
  }

  return {
    type: "oauth",
    access: token.access,
    refresh: token.refresh,
    expires: token.expires,
    accountId,
  };
}

async function exchangeAuthorizationCodeForCredentials(
  code: string,
  verifier: string,
  redirectUri: string,
  signal?: AbortSignal,
): Promise<OAuthCredential> {
  return credentialsFromToken(await exchangeAuthorizationCode(code, verifier, redirectUri, signal));
}

async function loginOpenAICodexDeviceCode(interaction: AuthInteraction): Promise<OAuthCredential> {
  const device = await startOpenAICodexDeviceAuth(interaction.signal);
  interaction.notify({
    type: "device_code",
    userCode: device.userCode,
    verificationUri: DEVICE_VERIFICATION_URI,
    intervalSeconds: device.intervalSeconds,
    expiresInSeconds: DEVICE_CODE_TIMEOUT_SECONDS,
  });
  const code = await pollOpenAICodexDeviceAuth(device, interaction.signal);
  return exchangeAuthorizationCodeForCredentials(
    code.authorizationCode,
    code.codeVerifier,
    DEVICE_REDIRECT_URI,
    interaction.signal,
  );
}

async function loginOpenAICodex(interaction: AuthInteraction): Promise<OAuthCredential> {
  const nodeModules = await loadNodeOAuthModules();
  const { verifier, state, url } = await createAuthorizationFlow(nodeModules.randomBytes);
  const server = await startLocalOAuthServer(state, nodeModules.http);
  const manualAbort = new AbortController();
  let code: string | undefined;
  let manualCode: string | undefined;
  let manualError: Error | undefined;

  interaction.notify({
    type: "auth_url",
    url,
    instructions:
      "Open this URL in a browser. On a remote machine, paste the final redirect URL here.",
  });

  try {
    const manualPromise = interaction
      .prompt({
        type: "manual_code",
        message:
          "Complete login in your browser, or paste the authorization code / redirect URL here:",
        placeholder: REDIRECT_URI,
        signal: manualAbort.signal,
      })
      .then((input) => {
        manualCode = input;
        server.cancelWait();
        return undefined;
      })
      .catch((error) => {
        manualError = error instanceof Error ? error : new Error(String(error));
        server.cancelWait();
      });

    const result = await server.waitForCode();
    if (manualError) throw manualError;
    if (result?.type === "error") {
      throw authorizationCallbackError(result.error);
    }
    if (result?.type === "code") {
      code = result.code;
    } else if (manualCode) {
      code = authorizationCodeFromInput(manualCode, state);
    }

    if (!code) {
      await manualPromise;
      if (manualError) throw manualError;
      if (manualCode) {
        code = authorizationCodeFromInput(manualCode, state);
      }
    }

    if (!code) throw new Error("Missing authorization code");
    return exchangeAuthorizationCodeForCredentials(
      code,
      verifier,
      REDIRECT_URI,
      interaction.signal,
    );
  } finally {
    manualAbort.abort();
    server.close();
  }
}

/**
 * Refresh OpenAI Codex OAuth token
 */
async function refreshOpenAICodexToken(
  credential: OAuthCredential,
  signal?: AbortSignal,
): Promise<OAuthCredential> {
  const accountId = credential.accountId;
  return credentialsFromToken(
    await refreshAccessToken(credential, signal),
    typeof accountId === "string" && accountId !== "" ? accountId : undefined,
  );
}

export const openaiCodexOAuth: OAuthAuth = {
  name: "OpenAI (ChatGPT Plus/Pro)",

  async login(interaction) {
    const method = await interaction.prompt({
      type: "select",
      message: "Select OpenAI Codex login method:",
      options: [
        { id: OPENAI_CODEX_BROWSER_LOGIN_METHOD, label: "Browser login (default)" },
        { id: OPENAI_CODEX_DEVICE_CODE_LOGIN_METHOD, label: "Device code login (headless)" },
      ],
    });

    if (method === OPENAI_CODEX_DEVICE_CODE_LOGIN_METHOD) {
      return loginOpenAICodexDeviceCode(interaction);
    }
    if (method !== OPENAI_CODEX_BROWSER_LOGIN_METHOD) {
      throw new Error(`Unknown OpenAI Codex login method: ${method}`);
    }

    return loginOpenAICodex(interaction);
  },

  refresh: refreshOpenAICodexToken,

  async toAuth(credential) {
    return { apiKey: credential.access };
  },
};
