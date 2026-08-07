/**
 * Radius gateway OAuth flow.
 *
 * Radius is a pi-messages gateway. OAuth client APIs live on the configured
 * gateway; only the interactive browser authorization endpoint is discovered.
 * Model catalog loading is owned by the Radius provider.
 *
 * NOTE: This module uses node:http for the OAuth callback server.
 * It is only intended for CLI use, not browser environments.
 */

// NEVER convert to top-level imports - breaks browser/Vite builds
import { normalizeRadiusGatewayUrl } from "../../providers/radius-config.ts";
import type { AuthInteraction, OAuthAuth, OAuthCredential } from "../types.ts";
import { pollOAuthDeviceCodeFlow } from "./device-code.ts";
import { oauthError, OAuthError } from "./error.ts";
import { formatCallbackHost, getCallbackHost, isLoopbackRequestHost } from "./loopback.ts";
import { oauthErrorHtml, oauthSuccessHtml } from "./oauth-page.ts";
import { generatePKCE } from "./pkce.ts";

// oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
let httpModule: typeof import("node:http") | null = null;
if (typeof process !== "undefined" && (process.versions?.node || process.versions?.bun)) {
  void import("node:http")
    .then((m) => {
      httpModule = m;
      return undefined;
    })
    .catch(() => {
      // http unavailable in this runtime; OAuth callback server is not used
    });
}

const CALLBACK_PATH = "/oauth/callback";
const TOKEN_EXPIRY_SKEW_MS = 60_000;
const LOGIN_METHOD_BROWSER = "browser";
const LOGIN_METHOD_DEVICE_CODE = "device-code";
const OAUTH_CLIENT_ID = "pi-gateway";
const OAUTH_SCOPE = "gateway offline_access";
const OAUTH_DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

type RadiusOAuthDiscovery = {
  authorizationEndpoint: string;
};

type DeviceAuthorizationResponse = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval?: number;
};

/**
 * Refuse a redirect rather than follow it. 307 and 308 replay the method and the
 * body, so a gateway answering a token request with one would hand the refresh
 * token in that body to whatever host it names - and the runtime would follow
 * without telling anyone. `redirect: "manual"` on every request below keeps that
 * decision here: a credential does not leave the origin that issued it.
 */
async function assertNotRedirect(response: Response, what: string): Promise<void> {
  if (response.status < 300 || response.status >= 400) return;
  await response.body?.cancel();
  throw oauthError(`${what} was redirected away from the gateway`, response.status);
}

/**
 * A url the gateway named that is about to be launched or printed. The gateway's
 * answer is untrusted input: `open`/`xdg-open` hand anything that is not http(s)
 * to a registered protocol handler - `file://` included - with no click, so the
 * scheme is checked here at the parse site where every consumer inherits it.
 * Parsing also normalizes the value, which percent-encodes any control character
 * that would otherwise reach a terminal.
 */
function httpsUrlFromGateway(value: string, what: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${what} is not a valid URL`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`${what} must be an https URL`);
  }
  return url.toString();
}

async function loadRadiusOAuthDiscovery(gateway: string): Promise<RadiusOAuthDiscovery> {
  const response = await fetch(new URL("/v1/oauth", gateway), {
    headers: { accept: "application/json" },
    redirect: "manual",
  });

  await assertNotRedirect(response, "Radius OAuth config request");

  if (!response.ok) {
    await response.body?.cancel();
    throw oauthError("Radius OAuth config request failed", response.status);
  }

  const discovery = (await response.json()) as Partial<RadiusOAuthDiscovery>;
  if (typeof discovery.authorizationEndpoint !== "string") {
    throw new Error(`Invalid Radius OAuth config from ${gateway}`);
  }
  return {
    authorizationEndpoint: httpsUrlFromGateway(
      discovery.authorizationEndpoint,
      `Radius OAuth authorization endpoint from ${gateway}`,
    ),
  };
}

class OAuthResponseError extends OAuthError {
  readonly oauthError?: string;

  constructor(status: number, oauthCode: string | undefined, message: string) {
    super(message, status);
    this.oauthError = oauthCode;
  }
}

async function readOAuthResponseError(
  response: Response,
  message: string,
): Promise<OAuthResponseError> {
  const text = await response.text().catch(() => "");
  let oauthCode: string | undefined;

  if (text) {
    try {
      const data = JSON.parse(text) as { error?: unknown; error_description?: unknown };
      oauthCode = typeof data.error === "string" ? data.error : undefined;
    } catch {
      // Preserve status/category only; remote text must not surface.
    }
  }

  return new OAuthResponseError(response.status, oauthCode, message);
}

async function requestOAuthToken(
  gateway: string,
  body: URLSearchParams,
  signal?: AbortSignal,
): Promise<OAuthCredential> {
  let response: Response;
  try {
    response = await fetch(new URL("/v1/oauth/token", gateway), {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual",
      signal,
    });
  } catch {
    if (signal?.aborted) {
      throw new Error("Login cancelled");
    }
    throw oauthError("Radius OAuth token request failed");
  }

  await assertNotRedirect(response, "Radius OAuth token request");

  if (!response.ok) {
    throw await readOAuthResponseError(response, "Radius OAuth token request failed");
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    scope?: string;
  };

  return {
    type: "oauth",
    access: data.access_token,
    refresh: data.refresh_token,
    expires: Date.now() + data.expires_in * 1000 - TOKEN_EXPIRY_SKEW_MS,
    scope: data.scope,
  };
}

type OAuthCallbackServer = {
  callbackUrl: string;
  waitForCode(): Promise<string | null>;
  close(): void;
};

function sendPage(
  // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
  response: import("node:http").ServerResponse,
  status: number,
  html: string,
): void {
  response.statusCode = status;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(html);
}

function startOAuthCallbackServer(
  expectedState: string,
  signal: AbortSignal | undefined,
): Promise<OAuthCallbackServer> {
  if (!httpModule) {
    throw new Error("Radius OAuth is only available in Node.js environments");
  }

  const callbackHost = getCallbackHost();
  let resolveWait: ((code: string | null) => void) | undefined;
  let settled = false;
  const wait = new Promise<string | null>((resolve) => {
    resolveWait = resolve;
  });
  const finish = (code: string | null) => {
    if (settled) {
      return;
    }
    settled = true;
    signal?.removeEventListener("abort", onAbort);
    resolveWait?.(code);
  };
  const onAbort = () => finish(null);
  signal?.addEventListener("abort", onAbort, { once: true });

  const server = httpModule.createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${formatCallbackHost(callbackHost)}`);
    if (url.pathname !== CALLBACK_PATH) {
      sendPage(response, 404, oauthErrorHtml("Callback route not found."));
      return;
    }
    if (!isLoopbackRequestHost(request.headers.host)) {
      sendPage(response, 403, oauthErrorHtml("OAuth callback host not allowed."));
      return;
    }
    if (url.searchParams.get("state") !== expectedState) {
      sendPage(response, 400, oauthErrorHtml("OAuth state mismatch."));
      return;
    }

    const error = url.searchParams.get("error");
    if (error) {
      sendPage(response, 400, oauthErrorHtml("Radius OAuth authorization was denied."));
      finish(null);
      return;
    }

    const code = url.searchParams.get("code");
    if (!code) {
      sendPage(response, 400, oauthErrorHtml("Missing authorization code."));
      return;
    }

    sendPage(response, 200, oauthSuccessHtml("Signed in to Radius. You may now close this page."));
    finish(code);
  });

  return new Promise((resolve) => {
    server
      .listen(0, callbackHost, () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          finish(null);
          resolve({ callbackUrl: "", waitForCode: async () => null, close: () => {} });
          return;
        }
        resolve({
          callbackUrl: `http://${formatCallbackHost(callbackHost)}:${address.port}${CALLBACK_PATH}`,
          waitForCode: () => wait,
          close: () => {
            finish(null);
            server.close();
          },
        });
      })
      .once("error", () => {
        finish(null);
        resolve({ callbackUrl: "", waitForCode: async () => null, close: () => {} });
      });
  });
}

async function loginWithBrowser(
  gateway: string,
  authorizationEndpoint: string,
  interaction: AuthInteraction,
): Promise<OAuthCredential> {
  const { verifier, challenge } = await generatePKCE();
  const state = crypto.randomUUID();
  const callbackServer = await startOAuthCallbackServer(state, interaction.signal);
  const redirectUri = callbackServer.callbackUrl;
  const authorizeUrl = new URL(authorizationEndpoint);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: OAUTH_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: OAUTH_SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
    handoff: "url",
    state,
  }).toString();

  interaction.notify({
    type: "progress",
    message: `Listening for OAuth callback on ${redirectUri}`,
  });
  interaction.notify({
    type: "auth_url",
    url: authorizeUrl.toString(),
    instructions: "Continue in your browser.",
  });

  try {
    const code = await callbackServer.waitForCode();
    if (!code) {
      if (interaction.signal?.aborted) {
        throw new Error("Login cancelled");
      }
      throw new Error("OAuth callback did not complete.");
    }
    return await requestOAuthToken(
      gateway,
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: OAUTH_CLIENT_ID,
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
      }),
      interaction.signal,
    );
  } finally {
    callbackServer.close();
  }
}

async function requestDeviceAuthorization(
  gateway: string,
  signal: AbortSignal | undefined,
): Promise<DeviceAuthorizationResponse> {
  let response: Response;
  try {
    response = await fetch(new URL("/v1/oauth/device", gateway), {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: OAUTH_CLIENT_ID, scope: OAUTH_SCOPE }),
      redirect: "manual",
      signal,
    });
  } catch {
    if (signal?.aborted) {
      throw new Error("Login cancelled");
    }
    throw oauthError("Radius OAuth device authorization request failed");
  }

  await assertNotRedirect(response, "Radius OAuth device authorization request");

  if (!response.ok) {
    throw await readOAuthResponseError(response, "Radius OAuth device authorization failed");
  }

  const data = (await response.json()) as Partial<DeviceAuthorizationResponse>;
  if (!data.device_code || !data.user_code || !data.verification_uri || !data.expires_in) {
    throw new Error("Radius OAuth device authorization response is missing required fields");
  }

  return {
    device_code: data.device_code,
    user_code: data.user_code,
    verification_uri: httpsUrlFromGateway(
      data.verification_uri,
      `Radius OAuth verification URI from ${gateway}`,
    ),
    expires_in: data.expires_in,
    interval: data.interval,
  };
}

async function loginWithDeviceCode(
  gateway: string,
  interaction: AuthInteraction,
): Promise<OAuthCredential> {
  const device = await requestDeviceAuthorization(gateway, interaction.signal);
  interaction.notify({
    type: "device_code",
    userCode: device.user_code,
    verificationUri: device.verification_uri,
    intervalSeconds: device.interval,
    expiresInSeconds: device.expires_in,
  });

  return pollOAuthDeviceCodeFlow<OAuthCredential>({
    intervalSeconds: device.interval,
    expiresInSeconds: device.expires_in,
    signal: interaction.signal,
    poll: async () => {
      try {
        const credentials = await requestOAuthToken(
          gateway,
          new URLSearchParams({
            grant_type: OAUTH_DEVICE_CODE_GRANT_TYPE,
            client_id: OAUTH_CLIENT_ID,
            device_code: device.device_code,
          }),
          interaction.signal,
        );
        return { status: "complete", value: credentials };
      } catch (error) {
        if (!(error instanceof OAuthResponseError)) {
          throw error;
        }
        switch (error.oauthError) {
          case "authorization_pending":
            return { status: "pending" };
          case "slow_down":
            return { status: "slow_down" };
          case "expired_token":
            return { status: "failed", message: "Device authorization expired." };
          case "access_denied":
            return { status: "failed", message: "Device authorization was denied." };
          default:
            throw error;
        }
      }
    },
  });
}

export interface RadiusOAuthOptions {
  name: string;
  gateway: string;
}

export function createRadiusOAuth(options: RadiusOAuthOptions): OAuthAuth {
  const gateway = normalizeRadiusGatewayUrl(options.gateway);

  return {
    name: options.name,

    async login(interaction): Promise<OAuthCredential> {
      const loginMethod = await interaction.prompt({
        type: "select",
        message: `Sign in to ${options.name}:`,
        options: [
          { id: LOGIN_METHOD_BROWSER, label: "Sign in with browser (recommended)" },
          {
            id: LOGIN_METHOD_DEVICE_CODE,
            label: "Sign in with device code (when signing in from another device)",
          },
        ],
      });

      if (loginMethod === LOGIN_METHOD_DEVICE_CODE) {
        return loginWithDeviceCode(gateway, interaction);
      }
      if (loginMethod === LOGIN_METHOD_BROWSER) {
        const discovery = await loadRadiusOAuthDiscovery(gateway);
        return loginWithBrowser(gateway, discovery.authorizationEndpoint, interaction);
      }
      throw new Error(`Unknown ${options.name} sign-in method: ${loginMethod}`);
    },

    async refresh(credential, signal): Promise<OAuthCredential> {
      const refreshed = await requestOAuthToken(
        gateway,
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: OAUTH_CLIENT_ID,
          refresh_token: credential.refresh,
        }),
        signal,
      );
      return refreshed;
    },

    async toAuth(credential) {
      return { apiKey: credential.access };
    },
  };
}
