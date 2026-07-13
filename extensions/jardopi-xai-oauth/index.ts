/**
 * jardopi-xai-oauth — Grok subscription OAuth (PLAN ext #23, B/D3-B).
 *
 * Pi's `xai` provider is API-key only. This adds an RFC-8628 device-code login
 * (built on core/oauth-device) so Grok runs on the subscription instead of an
 * API key. Endpoints are host-pinned to `*.x.ai`; the client id is overridable
 * via `XAI_OAUTH_CLIENT_ID`. Identity is `grok-cli/*` if a UA is needed — never
 * `jardopi` (L6). Prints the code + URL through the /login callbacks so it works
 * over SSH/headless.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { deviceLogin, refreshTokens, type OAuthTokens } from "../../core/index.ts";

/** Host-pinned to *.x.ai. Overridable only within that host for safety. */
export const XAI_DEVICE_AUTH_URL = "https://accounts.x.ai/oauth2/device/code";
export const XAI_TOKEN_URL = "https://accounts.x.ai/oauth2/token";
export const XAI_SCOPES = ["openid", "offline_access", "api"];
export const DEFAULT_CLIENT_ID = "grok-cli";
export const GROK_USER_AGENT = "grok-cli/1.0 (external, cli)";

export interface OAuthCredentialsLike {
  access: string;
  refresh?: string;
  expires?: number;
}

interface LoginCallbacks {
  onAuth: (info: { url: string }) => void;
  onPrompt?: (info: { message: string }) => Promise<string> | void;
}

export interface OAuthDeps {
  deviceLogin: typeof deviceLogin;
  refreshTokens: typeof refreshTokens;
  clientId: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function resolveClientId(): string {
  const override = process.env["XAI_OAUTH_CLIENT_ID"];
  return override !== undefined && override !== "" ? override : DEFAULT_CLIENT_ID;
}

function toCredentials(tokens: OAuthTokens): OAuthCredentialsLike {
  const creds: OAuthCredentialsLike = { access: tokens.access };
  if (tokens.refresh !== undefined) creds.refresh = tokens.refresh;
  if (tokens.expires !== undefined) creds.expires = tokens.expires;
  return creds;
}

/** Build the provider OAuth config (login/refresh/getApiKey). Deps injectable. */
export function buildXaiOAuth(deps: OAuthDeps): {
  name: string;
  login: (callbacks: LoginCallbacks) => Promise<OAuthCredentialsLike>;
  refreshToken: (credentials: OAuthCredentialsLike) => Promise<OAuthCredentialsLike>;
  getApiKey: (credentials: OAuthCredentialsLike) => string;
} {
  return {
    name: "Grok (subscription)",
    async login(callbacks) {
      const tokens = await deps.deviceLogin({
        deviceAuthUrl: XAI_DEVICE_AUTH_URL,
        tokenUrl: XAI_TOKEN_URL,
        clientId: deps.clientId,
        scopes: XAI_SCOPES,
        ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.sleep !== undefined ? { sleep: deps.sleep } : {}),
        ...(deps.now !== undefined ? { now: deps.now } : {}),
        onCode: (info) => {
          const url = info.verificationUriComplete ?? info.verificationUri;
          callbacks.onAuth({ url });
          // Surface the user code for the manual-entry path (headless/SSH).
          void callbacks.onPrompt?.({
            message: `Grok: open ${info.verificationUri} and enter code ${info.userCode}`,
          });
        },
      });
      return toCredentials(tokens);
    },
    async refreshToken(credentials) {
      if (credentials.refresh === undefined) return credentials;
      const tokens = await deps.refreshTokens({
        tokenUrl: XAI_TOKEN_URL,
        clientId: deps.clientId,
        refreshToken: credentials.refresh,
        ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.now !== undefined ? { now: deps.now } : {}),
      });
      return toCredentials(tokens);
    },
    getApiKey(credentials) {
      return credentials.access;
    },
  };
}

export default function (pi: ExtensionAPI): void {
  const oauth = buildXaiOAuth({ deviceLogin, refreshTokens, clientId: resolveClientId() });
  // Attach OAuth (and a first-party UA) to the existing xai provider, keeping
  // its built-in models. registerProvider merges onto the existing provider.
  // Double-cast: our OAuth credential shape is structurally compatible with the
  // provider's generic OAuthConfig but not nominally assignable through it.
  const config = { headers: { "user-agent": GROK_USER_AGENT }, oauth } as unknown as Parameters<
    ExtensionAPI["registerProvider"]
  >[1];
  pi.registerProvider("xai", config);
}
