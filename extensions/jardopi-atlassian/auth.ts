/**
 * jardopi-atlassian/auth — zero-config OAuth 2.1 login via Atlassian's hosted
 * MCP server.
 *
 * Replicates the `mcp-remote` client flow natively (L7: no npm dep, no shell
 * out): RFC 8414 authorization-server metadata discovery → RFC 7591 Dynamic
 * Client Registration (mints an ephemeral `client_id` per login — no
 * pre-registered app, no client secret) → authorization-code + PKCE with a
 * localhost callback via core's oauth-code helper. The DCR client_name is the
 * honest "jardopi" — L6 first-party impersonation applies to model providers
 * only, and nothing jardopi-branded ever appears in the authorize URL (the
 * client_id is server-minted and opaque).
 *
 * Scopes are the real read/write boundary: the default login requests ONLY
 * read scopes (a leaked read-only token cannot write); `--write` performs a
 * step-up re-auth that adds the write scopes. Tool-layer filtering is a UX
 * nicety on top, never the enforcement.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { type AuthCodeCallbackWaiter, type OAuthTokens } from "../../core/index.ts";
import { authCodeLogin } from "../../core/oauth-code.ts";
import {
  AtlassianError,
  AUTH_TIMEOUT_MS,
  DEFAULT_REDIRECT_URI,
  fetchWithTimeout,
  MCP_ENDPOINT,
} from "./api.ts";

/** RFC 8414 authorization-server metadata for the MCP server. */
export const MCP_METADATA_URL = "https://mcp.atlassian.com/.well-known/oauth-authorization-server";

/** Default (least-privilege) scopes: read everything, write nothing. */
export const READ_SCOPES = [
  "read:jira-user",
  "read:jira-work",
  "read:confluence-content.all",
  "read:confluence-space.summary",
  "search:confluence",
  "read:confluence-user",
  "offline_access",
] as const;

/** Added only by the explicit `--write` step-up re-auth. */
export const WRITE_SCOPES = [
  "write:jira-work",
  "write:confluence-content",
  "write:confluence-space",
] as const;

/** Scope set for a login: read-only by default, read+write on step-up. */
export function scopesFor(write: boolean): string[] {
  return write ? [...READ_SCOPES, ...WRITE_SCOPES] : [...READ_SCOPES];
}

// ---------------------------------------------------------------------------
// RFC 8414 discovery
// ---------------------------------------------------------------------------

/** The slice of the RFC 8414 metadata this flow needs (external input). */
const AuthServerMetadata = Type.Object({
  authorization_endpoint: Type.String(),
  token_endpoint: Type.String(),
  registration_endpoint: Type.Optional(Type.String()),
});

export interface DiscoveredAuthServer {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
}

function requireHttps(url: string, label: string): string {
  if (!url.startsWith("https://")) {
    throw new AtlassianError(`OAuth discovery returned a non-https ${label}: ${url}`);
  }
  return url;
}

/**
 * Fetch and validate the MCP server's authorization-server metadata. The
 * `issuer` field is deliberately NOT validated: Atlassian's MCP metadata has a
 * known RFC 8414 issuer-mismatch bug (filed 2026-06-12).
 */
export async function discoverAuthServer(fetchImpl: typeof fetch): Promise<DiscoveredAuthServer> {
  const response = await fetchImpl(MCP_METADATA_URL, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (response.status !== 200) {
    throw new AtlassianError(`Atlassian OAuth metadata discovery failed (HTTP ${response.status})`);
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!Check(AuthServerMetadata, body)) {
    throw new AtlassianError("Atlassian OAuth metadata is malformed (missing endpoints)");
  }
  if (body.registration_endpoint === undefined) {
    throw new AtlassianError(
      "Atlassian auth server does not advertise Dynamic Client Registration",
    );
  }
  return {
    authorizationEndpoint: requireHttps(body.authorization_endpoint, "authorization_endpoint"),
    tokenEndpoint: requireHttps(body.token_endpoint, "token_endpoint"),
    registrationEndpoint: requireHttps(body.registration_endpoint, "registration_endpoint"),
  };
}

// ---------------------------------------------------------------------------
// RFC 7591 Dynamic Client Registration
// ---------------------------------------------------------------------------

const RegistrationResponse = Type.Object({
  client_id: Type.String(),
});

/** Register an ephemeral public client; returns the minted client_id. */
export async function registerClient(
  fetchImpl: typeof fetch,
  registrationEndpoint: string,
  redirectUri: string,
): Promise<string> {
  const response = await fetchImpl(registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: "jardopi",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (response.status !== 201 && response.status !== 200) {
    throw new AtlassianError(
      `Atlassian dynamic client registration failed (HTTP ${response.status})`,
    );
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!Check(RegistrationResponse, body) || body.client_id === "") {
    throw new AtlassianError("Atlassian client registration response missing client_id");
  }
  return body.client_id;
}

// ---------------------------------------------------------------------------
// The full login: discover → register → PKCE authorization-code
// ---------------------------------------------------------------------------

export interface McpLoginOptions {
  fetchImpl: typeof fetch;
  now: () => number;
  /** Step-up: request the write scopes on top of the read set. */
  write: boolean;
  /** Called once with the authorize URL to show/open for the user. */
  onAuthUrl: (url: string) => void;
  waitForCallback?: AuthCodeCallbackWaiter;
  redirectUri?: string;
}

export interface McpLoginResult {
  tokens: OAuthTokens;
  /** The DCR-minted client id — needed for refresh, so it is persisted. */
  clientId: string;
  /** The discovered token endpoint — persisted for rotation-safe refresh. */
  tokenUrl: string;
  /** Scopes requested at login; drives read-only vs read-write mode. */
  scopes: string[];
}

/** Run the zero-config MCP OAuth 2.1 login; resolves with tokens + client. */
export async function mcpLogin(options: McpLoginOptions): Promise<McpLoginResult> {
  const redirectUri = options.redirectUri ?? DEFAULT_REDIRECT_URI;
  // Every login-path fetch is timeout-bounded: discovery, DCR, and —
  // critically — the token exchange, which core runs on this same `fetchImpl`.
  // Without it a hung token endpoint hangs the turn AFTER the browser callback
  // has already resolved (the reported post-OAuth hard hang).
  const timedFetch = fetchWithTimeout(options.fetchImpl, AUTH_TIMEOUT_MS);
  const server = await discoverAuthServer(timedFetch);
  const clientId = await registerClient(timedFetch, server.registrationEndpoint, redirectUri);
  const scopes = scopesFor(options.write);
  const tokens = await authCodeLogin({
    authUrl: server.authorizationEndpoint,
    tokenUrl: server.tokenEndpoint,
    clientId,
    scopes,
    redirectUri,
    // resource (RFC 8707) binds the minted token to the MCP endpoint — the
    // only transport the tool uses. The old `audience:
    // api.atlassian.com` was the classic-REST vestige behind the post-login
    // 401s: the auth server binds tokens to the MCP resource regardless, so
    // classic REST calls were always rejected. prompt=consent forces a fresh
    // grant so a step-up re-auth always re-asks instead of silently reusing
    // the old one.
    extraAuthParams: { resource: MCP_ENDPOINT, prompt: "consent" },
    // RFC 8707 requires the resource in the token request as well as the
    // authorization request — the token endpoint is where the audience is
    // actually minted.
    extraTokenParams: { resource: MCP_ENDPOINT },
    onAuthUrl: options.onAuthUrl,
    // Timeout-bounded so the token exchange (core runs it on this fetch) can
    // never hang after the browser callback resolves.
    fetchImpl: timedFetch,
    now: options.now,
    ...(options.waitForCallback !== undefined ? { waitForCallback: options.waitForCallback } : {}),
  });
  return { tokens, clientId, tokenUrl: server.tokenEndpoint, scopes };
}
