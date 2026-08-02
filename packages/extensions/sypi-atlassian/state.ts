/**
 * sypi-atlassian/state: token state and refresh boundaries.
 *
 * Ops call Atlassian's hosted MCP server over MCP's streamable-http
 * transport, never the classic Cloud REST API — login mints tokens
 * audience-bound to the MCP resource (RFC 8707), invalid for classic REST.
 * Dynamic client registration is the only way this extension authenticates:
 * nothing here reads a client id or secret the user had to obtain.
 *
 * All state lives under product-state `atlassian/`. Every network call
 * goes through an injected `fetch`, so tests run fully offline.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import type {
  ExtensionCredentialHost,
  ExtensionOAuthHost,
  ExtensionOAuthTokens,
} from "@synthryn/sypi-coding-agent/extension-api";
import { asNumber, asRecord, asString, stringArray } from "./json.ts";

/** Keyring coordinates a withdrawn self-registered-app path used to write to;
 * kept solely so {@link purgeSelfRegisteredCredentials} can delete the entry. */
const CREDENTIAL_SERVICE = "sypi-atlassian";
const RETIRED_SECRET_ACCOUNT = "legacy3lo-client-secret";

/** Atlassian's hosted MCP endpoint: the streamable-http POST target AND the
 * RFC 8707 resource the login mints tokens for. */
export const MCP_ENDPOINT = "https://mcp.atlassian.com/v1/mcp";
export const DEFAULT_REDIRECT_URI = "http://localhost:8976/atlassian/callback";

export class AtlassianError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AtlassianError";
  }
}

/** HTTP-status–carrying failure from the MCP endpoint (drives refresh-on-401). */
export class AtlassianHttpError extends AtlassianError {
  readonly status: number;

  constructor(status: number) {
    super(`Atlassian MCP endpoint returned HTTP ${status}`);
    this.name = "AtlassianHttpError";
    this.status = status;
  }
}

/**
 * Per-request cap (ms) for the OAuth login-path fetches: RFC 8414 discovery,
 * RFC 7591 DCR, and the authorization-code token exchange. Without it a hung
 * auth/token endpoint stalls the turn after the browser callback resolves.
 */
export const AUTH_TIMEOUT_MS = 30_000;

/**
 * Wrap a `fetch` so every request it makes is bounded by `timeoutMs`. Aborts
 * AND races the returned promise, so even a transport that ignores the
 * `AbortSignal` can never hang the turn.
 */
export function fetchWithTimeout(fetchImpl: typeof fetch, timeoutMs: number): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AtlassianError(`Atlassian login request timed out after ${timeoutMs / 1000}s`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        fetchImpl(input, { ...init, signal: controller.signal }),
        timeout,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

// ---------------------------------------------------------------------------
// Withdrawn self-registered-app state: purged, never read
// ---------------------------------------------------------------------------

/** Where the withdrawn path kept its user-supplied client id and settings. */
export function configPath(): string {
  return join(extensionStateDir("atlassian"), "config.json");
}

/** What {@link purgeSelfRegisteredCredentials} actually deleted. */
export interface PurgeReport {
  configFile: boolean;
  keyringSecret: boolean;
  tokens: boolean;
}

export function purgeReportIsEmpty(report: PurgeReport): boolean {
  return !report.configFile && !report.keyringSecret && !report.tokens;
}

/**
 * Delete every trace of the withdrawn self-registered-app path: its config
 * file, the client secret an earlier build migrated into the OS keyring, and
 * any tokens it minted (recognisable by the absent DCR `clientId`, and
 * unusable now that the classic-REST transport is gone).
 *
 * Called on every `/atlassian` invocation so the removal reaches machines that
 * ran the old build, rather than leaving a stranded secret in the keyring.
 * Keyring deletion is best-effort: a headless run has no store to reach, and
 * the next interactive run purges it.
 */
export async function purgeSelfRegisteredCredentials(
  store: ExtensionCredentialHost,
): Promise<PurgeReport> {
  const report: PurgeReport = { configFile: false, keyringSecret: false, tokens: false };
  if (existsSync(configPath())) {
    rmSync(configPath(), { force: true });
    report.configFile = true;
  }
  try {
    report.keyringSecret = await store.delete(CREDENTIAL_SERVICE, RETIRED_SECRET_ACCOUNT);
  } catch {
    // Retired-state cleanup is best effort when secure storage is unavailable.
  }
  if (storedAuthKind() === "self-registered") {
    rmSync(authStorePath(), { force: true });
    report.tokens = true;
  }
  return report;
}

export interface StoredAuth {
  access: string;
  refresh?: string;
  /** Epoch ms when the access token expires. */
  expires?: number;
  /** Atlassian Cloud site id (from the MCP resource listing). */
  cloudId: string;
  /** e.g. https://acme.atlassian.net */
  siteUrl: string;
  siteName: string;
  /** The ephemeral DCR client the tokens were minted for; needed to refresh. */
  clientId: string;
  /** token_endpoint to refresh against, recorded at login (rotation-safe). */
  tokenUrl: string;
  /** Scopes granted at login: the real read-only vs read-write boundary. */
  scopes?: string[];
}

export function authStorePath(): string {
  return join(extensionStateDir("atlassian"), "tokens.json");
}

/** Read stored tokens; undefined when absent/invalid, this is the tool gate. */
export function readAuth(): StoredAuth | undefined {
  const record = asRecord(readAuthRecord());
  if (record === undefined) return undefined;
  const access = asString(record["access"]);
  const cloudId = asString(record["cloudId"]);
  const siteUrl = asString(record["siteUrl"]);
  const clientId = asString(record["clientId"]);
  const tokenUrl = asString(record["tokenUrl"]);
  if (access === undefined || cloudId === undefined || siteUrl === undefined) return undefined;
  // No clientId/tokenUrl means the tokens predate dynamic registration: minted
  // by the withdrawn self-registered-app path, unrefreshable and bound to a
  // transport this extension no longer speaks. Not a login.
  if (clientId === undefined || tokenUrl === undefined) return undefined;
  const auth: StoredAuth = {
    access,
    cloudId,
    siteUrl,
    siteName: asString(record["siteName"]) ?? siteUrl,
    clientId,
    tokenUrl,
  };
  const refresh = asString(record["refresh"]);
  if (refresh !== undefined) auth.refresh = refresh;
  const expires = asNumber(record["expires"]);
  if (expires !== undefined) auth.expires = expires;
  const scopes = stringArray(record["scopes"]);
  if (scopes !== undefined) auth.scopes = scopes;
  return auth;
}

function readAuthRecord(): unknown {
  try {
    return JSON.parse(readFileSync(authStorePath(), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Provenance of whatever sits in the token file: `"dcr"` for a dynamic-
 * registration login, `"self-registered"` for tokens the withdrawn path left
 * behind, `"none"` when there is nothing readable to classify.
 */
export function storedAuthKind(): "dcr" | "self-registered" | "none" {
  const record = asRecord(readAuthRecord());
  if (record === undefined || asString(record["access"]) === undefined) return "none";
  return asString(record["clientId"]) === undefined ? "self-registered" : "dcr";
}

/**
 * Persist tokens to the `0600` store, atomically (temp file then `rename`,
 * with `0600` re-asserted every write since `writeFileSync`'s `mode` is
 * ignored on an overwrite). The token value is never logged.
 */
export function writeAuth(auth: StoredAuth): void {
  const target = authStorePath();
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, target);
}

export function clearAuth(): void {
  rmSync(authStorePath(), { force: true });
}

/**
 * Combine fresh OAuth tokens with the selected site into a StoredAuth. The
 * client identity (clientId/tokenUrl/scopes) is carried over so a refresh
 * never drops it, rotation-safe.
 */
export function mergeTokens(
  site: Pick<StoredAuth, "cloudId" | "siteUrl" | "siteName" | "clientId" | "tokenUrl"> &
    Partial<Pick<StoredAuth, "scopes">>,
  tokens: ExtensionOAuthTokens,
): StoredAuth {
  const auth: StoredAuth = {
    access: tokens.access,
    cloudId: site.cloudId,
    siteUrl: site.siteUrl,
    siteName: site.siteName,
    clientId: site.clientId,
    tokenUrl: site.tokenUrl,
  };
  if (tokens.refresh !== undefined) auth.refresh = tokens.refresh;
  if (tokens.expires !== undefined) auth.expires = tokens.expires;
  if (site.scopes !== undefined) auth.scopes = site.scopes;
  return auth;
}

/**
 * Whether the stored tokens can write at all (scope-level truth). Every login
 * records its scopes, so an absent list is an unknown grant: treat it as
 * read-only rather than assume write.
 */
export function tokenAllowsWrite(auth: StoredAuth | undefined): boolean {
  if (auth === undefined || auth.scopes === undefined) return false;
  return auth.scopes.some((scope) => scope.startsWith("write:"));
}

// ---------------------------------------------------------------------------
// Token refresh (the only non-MCP HTTP this extension makes)
// ---------------------------------------------------------------------------

export interface HttpDeps {
  fetchImpl: typeof fetch;
  now: () => number;
  oauth: ExtensionOAuthHost;
}

export async function refreshStored(deps: HttpDeps, auth: StoredAuth): Promise<StoredAuth> {
  if (auth.refresh === undefined) {
    throw new AtlassianError("Atlassian token expired and no refresh token — run /atlassian login");
  }
  // A refresh is a token request, so it re-states the RFC 8707 resource;
  // otherwise a rotated token could come back with a different (or broader)
  // audience than the one minted at login.
  const tokens = await deps.oauth.refreshCode({
    tokenUrl: auth.tokenUrl,
    clientId: auth.clientId,
    tokenParams: { resource: MCP_ENDPOINT },
    refreshToken: auth.refresh,
    timeoutMs: AUTH_TIMEOUT_MS,
  });
  const next = mergeTokens(auth, tokens);
  writeAuth(next);
  return next;
}

export interface AccessibleSite {
  id: string;
  url: string;
  name: string;
}
