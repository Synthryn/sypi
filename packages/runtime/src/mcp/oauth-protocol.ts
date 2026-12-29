import { createHash, randomBytes } from "node:crypto";
import { preparePinnedMcpFetch } from "./pinned-http.ts";

/** What the authorization server and the protected resource told us, enough to run the code flow. */
export interface OAuthEndpoints {
  readonly issuer: string;
  /** RFC 9207: what `iss` in the authorization response must equal, and whether it must be there. */
  readonly responseIssuer: string;
  readonly responseIssuerRequired: boolean;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string;
  /** The server accepts an https address of a metadata document as the client id. */
  readonly clientMetadataDocuments: boolean;
  readonly revocationEndpoint?: string;
  /** RFC 8707 resource indicator: the canonical URL of the MCP server. */
  readonly resource: string;
  /** Scope to request, when the server or the configuration names any. */
  readonly scope?: string;
}

export interface OAuthTokens {
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** Epoch milliseconds, when the server states a lifetime. */
  readonly expiresAt?: number;
  readonly scope?: string;
  readonly idToken?: string;
}

/** Distinguishes a refused refresh token (sign in again) from a network failure (try again). */
export class OAuthGrantRejected extends Error {}

export interface OAuthIo {
  readonly signal: AbortSignal;
  readonly now?: () => number;
  /** Pinned, address-checked fetch per URL; replaced only by tests. */
  readonly fetchFor?: (
    url: string,
  ) => Promise<(input: string, init: RequestInit) => Promise<Response>>;
  readonly allowPrivateAddresses?: boolean;
}

const REQUEST_MS = 20_000;
const MAX_BODY = 131_072;
type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

function checkedUrl(value: unknown, what: string): string {
  const raw = text(value);
  if (raw === undefined) throw new Error(`OAuth ${what} is missing`);
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error(`OAuth ${what} is not a usable URL`);
  return url.href;
}

async function send(
  io: OAuthIo,
  url: string,
  init: RequestInit,
): Promise<{ readonly status: number; readonly headers: Headers; readonly body: string }> {
  const fetcher = await (io.fetchFor?.(url) ??
    preparePinnedMcpFetch(url, io.allowPrivateAddresses === true, io.signal));
  const response = await fetcher(url, {
    redirect: "error",
    ...init,
    signal: AbortSignal.any([io.signal, AbortSignal.timeout(REQUEST_MS)]),
  });
  const body = await response.text();
  if (body.length > MAX_BODY) throw new Error("OAuth response is too large");
  return { status: response.status, headers: response.headers, body };
}

const json = (body: string): Json | undefined => {
  try {
    return object(JSON.parse(body));
  } catch {
    return undefined;
  }
};

async function getJson(io: OAuthIo, url: string): Promise<Json | undefined> {
  try {
    const reply = await send(io, url, { method: "GET", headers: { accept: "application/json" } });
    return reply.status === 200 ? json(reply.body) : undefined;
  } catch (error) {
    if (io.signal.aborted) throw error;
    return undefined;
  }
}

function parseChallenge(header: string | null): { metadata?: string; scope?: string } {
  const read = (name: string): string | undefined =>
    new RegExp(`${name}="([^"]*)"`, "u").exec(header ?? "")?.[1] || undefined;
  const metadata = read("resource_metadata");
  const scope = read("scope");
  return { ...(metadata ? { metadata } : {}), ...(scope ? { scope } : {}) };
}

/** Well-known locations for metadata of `base`, path-aware as RFC 8414 / 9728 require. */
const wellKnown = (base: URL, name: string): string[] => {
  const path = base.pathname === "/" ? "" : base.pathname.replace(/\/$/u, "");
  return [
    ...new Set([`${base.origin}/.well-known/${name}${path}`, `${base.origin}/.well-known/${name}`]),
  ];
};

/**
 * Protected resource metadata (RFC 9728), then authorization server metadata (RFC 8414 or OpenID
 * discovery). A server without resource metadata is treated as its own authorization server.
 */
export async function discoverOAuth(
  serverUrl: string,
  configuredScopes: readonly string[] | undefined,
  io: OAuthIo,
): Promise<OAuthEndpoints> {
  const server = new URL(serverUrl);
  let challenge: { metadata?: string; scope?: string } = {};
  try {
    const probe = await send(io, serverUrl, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping" }),
    });
    if (probe.status === 401) challenge = parseChallenge(probe.headers.get("www-authenticate"));
  } catch (error) {
    if (io.signal.aborted) throw error;
  }
  const candidates = [
    ...(challenge.metadata === undefined ? [] : [challenge.metadata]),
    ...wellKnown(server, "oauth-protected-resource"),
  ];
  let resourceMeta: Json | undefined;
  for (const candidate of candidates) {
    const found = await getJson(io, candidate);
    if (found !== undefined && Array.isArray(found["authorization_servers"])) {
      resourceMeta = found;
      break;
    }
  }
  const servers = resourceMeta?.["authorization_servers"];
  const issuer = checkedUrl(
    Array.isArray(servers) && servers.length > 0 ? servers[0] : server.origin,
    "authorization server",
  );
  const issuerUrl = new URL(issuer);
  const metaCandidates = [
    ...wellKnown(issuerUrl, "oauth-authorization-server"),
    ...wellKnown(issuerUrl, "openid-configuration"),
    `${issuer.replace(/\/$/u, "")}/.well-known/openid-configuration`,
  ];
  let meta: Json | undefined;
  for (const candidate of metaCandidates) {
    meta = await getJson(io, candidate);
    if (meta !== undefined && text(meta["token_endpoint"]) !== undefined) break;
    meta = undefined;
  }
  if (meta === undefined) throw new Error("The authorization server publishes no metadata");
  const stated = text(meta["issuer"]);
  if (stated !== undefined && stated.replace(/\/$/u, "") !== issuer.replace(/\/$/u, ""))
    throw new Error("The authorization server metadata names a different issuer");
  const methods = meta["code_challenge_methods_supported"];
  if (!Array.isArray(methods) || !methods.includes("S256"))
    throw new Error("The authorization server does not support PKCE (S256)");
  const advertised = resourceMeta?.["resource"];
  const resource =
    typeof advertised === "string" &&
    server.href.startsWith(new URL(advertised).href.replace(/\/$/u, ""))
      ? new URL(advertised).href
      : server.href;
  const supported = resourceMeta?.["scopes_supported"];
  const scope =
    configuredScopes !== undefined && configuredScopes.length > 0
      ? configuredScopes.join(" ")
      : (challenge.scope ??
        (Array.isArray(supported) && supported.length > 0
          ? supported.filter((s) => typeof s === "string").join(" ")
          : undefined));
  const registration = text(meta["registration_endpoint"]);
  const revocation = text(meta["revocation_endpoint"]);
  return {
    issuer,
    responseIssuer: stated ?? issuer,
    responseIssuerRequired: meta["authorization_response_iss_parameter_supported"] === true,
    authorizationEndpoint: checkedUrl(meta["authorization_endpoint"], "authorization endpoint"),
    tokenEndpoint: checkedUrl(meta["token_endpoint"], "token endpoint"),
    clientMetadataDocuments: meta["client_id_metadata_document_supported"] === true,
    ...(registration === undefined
      ? {}
      : { registrationEndpoint: checkedUrl(registration, "registration endpoint") }),
    ...(revocation === undefined
      ? {}
      : { revocationEndpoint: checkedUrl(revocation, "revocation endpoint") }),
    resource,
    ...(scope === undefined || scope === "" ? {} : { scope }),
  };
}

export interface OAuthClient {
  readonly clientId: string;
  readonly clientSecret?: string;
}

/** Dynamic client registration (RFC 7591) as a public client with the given redirect. */
export async function registerClient(
  endpoints: OAuthEndpoints,
  redirectUri: string,
  clientName: string,
  io: OAuthIo,
): Promise<OAuthClient> {
  if (endpoints.registrationEndpoint === undefined)
    throw new Error(
      "The authorization server offers no dynamic client registration; configure an OAuth client id for this server",
    );
  const reply = await send(io, endpoints.registrationEndpoint, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(endpoints.scope === undefined ? {} : { scope: endpoints.scope }),
    }),
  });
  const body = json(reply.body);
  const clientId = text(body?.["client_id"]);
  if (reply.status >= 300 || clientId === undefined)
    throw new Error("Client registration was refused");
  const clientSecret = text(body?.["client_secret"]);
  return { clientId, ...(clientSecret === undefined ? {} : { clientSecret }) };
}

export interface Pkce {
  readonly verifier: string;
  readonly challenge: string;
}
export function createPkce(): Pkce {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizationUrl(
  endpoints: OAuthEndpoints,
  client: OAuthClient,
  redirectUri: string,
  state: string,
  pkce: Pkce,
): string {
  const url = new URL(endpoints.authorizationEndpoint);
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    resource: endpoints.resource,
    ...(endpoints.scope === undefined ? {} : { scope: endpoints.scope }),
  }))
    url.searchParams.set(name, value);
  return url.href;
}

function tokensOf(body: Json | undefined, now: number, previousRefresh?: string): OAuthTokens {
  const accessToken = text(body?.["access_token"]);
  if (accessToken === undefined) throw new Error("The token response has no access token");
  const type = text(body?.["token_type"]);
  if (type !== undefined && type.toLowerCase() !== "bearer")
    throw new Error("The token response is not a bearer token");
  const refreshToken = text(body?.["refresh_token"]) ?? previousRefresh;
  const lifetime = body?.["expires_in"];
  const scope = text(body?.["scope"]);
  const idToken = text(body?.["id_token"]);
  return {
    accessToken,
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(typeof lifetime === "number" && lifetime > 0 && lifetime < 31_536_000
      ? { expiresAt: now + lifetime * 1000 }
      : {}),
    ...(scope === undefined ? {} : { scope }),
    ...(idToken === undefined ? {} : { idToken }),
  };
}

async function tokenRequest(
  endpoints: Pick<OAuthEndpoints, "tokenEndpoint" | "resource">,
  client: OAuthClient,
  fields: Record<string, string>,
  io: OAuthIo,
  previousRefresh?: string,
): Promise<OAuthTokens> {
  const form = new URLSearchParams({
    ...fields,
    client_id: client.clientId,
    resource: endpoints.resource,
    ...(client.clientSecret === undefined ? {} : { client_secret: client.clientSecret }),
  });
  const reply = await send(io, endpoints.tokenEndpoint, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (reply.status >= 400 && reply.status < 500) {
    const reason = text(json(reply.body)?.["error"]) ?? String(reply.status);
    throw new OAuthGrantRejected(`The authorization server refused the grant (${reason})`);
  }
  if (reply.status >= 300) throw new Error(`The token endpoint failed (${reply.status})`);
  return tokensOf(json(reply.body), (io.now ?? Date.now)(), previousRefresh);
}

export const exchangeCode = (
  endpoints: OAuthEndpoints,
  client: OAuthClient,
  code: string,
  redirectUri: string,
  verifier: string,
  io: OAuthIo,
): Promise<OAuthTokens> =>
  tokenRequest(
    endpoints,
    client,
    { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier },
    io,
  );

/** A refresh answer that omits the refresh token keeps the old one. */
export const refreshTokens = (
  endpoints: Pick<OAuthEndpoints, "tokenEndpoint" | "resource">,
  client: OAuthClient,
  refreshToken: string,
  io: OAuthIo,
): Promise<OAuthTokens> =>
  tokenRequest(
    endpoints,
    client,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    io,
    refreshToken,
  );

/** RFC 7009 revocation, best effort: a server without it keeps the token until it expires. */
export async function revokeToken(
  revocationEndpoint: string,
  client: OAuthClient,
  token: string,
  hint: "access_token" | "refresh_token",
  io: OAuthIo,
): Promise<boolean> {
  try {
    const reply = await send(io, revocationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token,
        token_type_hint: hint,
        client_id: client.clientId,
        ...(client.clientSecret === undefined ? {} : { client_secret: client.clientSecret }),
      }).toString(),
    });
    return reply.status < 300;
  } catch {
    return false;
  }
}

/** A label for who signed in: an identity claim of the id token or access token, else the issuer host. */
export function accountLabel(tokens: OAuthTokens, issuer: string): string {
  for (const token of [tokens.idToken, tokens.accessToken]) {
    try {
      const claims = object(
        JSON.parse(Buffer.from(token?.split(".")[1] ?? "", "base64url").toString("utf8")),
      );
      const name =
        text(claims?.["email"]) ??
        text(claims?.["preferred_username"]) ??
        text(claims?.["name"]) ??
        text(claims?.["sub"]);
      if (name !== undefined) return name.slice(0, 120);
    } catch {
      // Opaque token: no claims to read.
    }
  }
  return new URL(issuer).host;
}
