/**
 * jardopi-atlassian/api — config + token store, MCP client, and the
 * Jira/Confluence operations behind the `atlassian` tool.
 *
 * Ops call Atlassian's hosted MCP server (`mcp.atlassian.com`) over
 * MCP's streamable-http transport — NOT the classic Cloud REST API. The MCP
 * login mints tokens audience-bound to the MCP resource (RFC 8707),
 * so they are invalid for classic REST (`/ex/jira/...` 401s); the MCP tools
 * are the only surface those tokens can reach. The tiny MCP requester here is
 * self-contained by design: L1 forbids importing the sibling `jardopi-mcp`
 * extension, and streamable-http replies arrive in the POST response, so no
 * decoupled transport is needed. The classic REST layer below is retained
 * ONLY for the deprecated `legacy3lo` flow (self-registered 3LO app, whose
 * tokens carry the classic REST audience); routing is by token provenance —
 * a stored DCR `clientId` means MCP, its absence means legacy REST.
 *
 * All state lives under `~/.pi/agent/jardopi/atlassian/` (L3). Every network
 * call goes through an injected `fetch`, so tests run fully offline. Output is
 * compact text — never raw JSON dumps.
 */
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir, type OAuthTokens } from "../../core/index.ts";
import { refreshAuthCodeTokens } from "../../core/oauth-code.ts";

export const ATLASSIAN_AUTH_URL = "https://auth.atlassian.com/authorize";
export const ATLASSIAN_TOKEN_URL = "https://auth.atlassian.com/oauth/token";
export const ATLASSIAN_API_BASE = "https://api.atlassian.com";
/** Atlassian's hosted MCP endpoint — the streamable-http POST target AND the
 * RFC 8707 resource the login mints tokens for. */
export const MCP_ENDPOINT = "https://mcp.atlassian.com/v1/mcp";
export const DEFAULT_REDIRECT_URI = "http://localhost:8976/atlassian/callback";
/** Classic 3LO scopes for the ops this tool exposes (+ offline_access for refresh). */
export const DEFAULT_SCOPES = [
  "read:jira-work",
  "write:jira-work",
  "read:confluence-content.all",
  "read:confluence-space.summary",
  "write:confluence-content",
  "search:confluence",
  "offline_access",
];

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
 * Per-request cap (ms) for the OAuth login-path fetches — RFC 8414 discovery,
 * RFC 7591 DCR, and the authorization-code token exchange. The MCP RPC path has
 * its own {@link MCP_TIMEOUT_MS}; the login path previously had NO timeout, so
 * a hung auth/token endpoint stalled the turn (the token exchange hangs AFTER
 * the browser callback has resolved — the "post-OAuth hard hang").
 */
export const AUTH_TIMEOUT_MS = 30_000;

/**
 * Wrap a `fetch` so every request it makes is bounded by `timeoutMs`. On expiry
 * the in-flight request is aborted AND the returned promise rejects via a race —
 * so even a transport that ignores the `AbortSignal` (see the login flow's
 * loopback edge cases) can never hang the turn. Mirrors {@link mcpRpc}'s cap for
 * the auth path, which core's token exchange runs on the passed `fetchImpl`.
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
// JSON narrowing helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? (value as unknown[]) : undefined;
}

/** Deep pick: `get(body, "fields", "status", "name")`. */
function get(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    const record = asRecord(current);
    if (record === undefined) return undefined;
    current = record[key];
  }
  return current;
}

function stringArray(value: unknown): string[] | undefined {
  const items = asArray(value);
  if (items === undefined) return undefined;
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") return undefined;
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Config (OAuth app registration) + stored tokens — jardopi state, never a repo
// ---------------------------------------------------------------------------

export interface AtlassianConfig {
  /** OAuth 2.0 (3LO) app client id from developer.atlassian.com (config value, not an API key). */
  clientId: string;
  /** Only if the app was registered as a confidential client. */
  clientSecret?: string;
  redirectUri: string;
  scopes: string[];
  /**
   * DEPRECATED escape hatch: set `"legacy3lo": true` to make
   * `/atlassian login` use this self-registered 3LO app instead of the
   * zero-config MCP DCR flow. Will be removed once the MCP path is proven.
   */
  legacy3lo: boolean;
}

export function configPath(): string {
  return join(stateDir("atlassian"), "config.json");
}

/** Read `atlassian/config.json`; undefined when missing or lacking a clientId. */
export function readConfig(): AtlassianConfig | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath(), "utf8"));
  } catch {
    return undefined;
  }
  const record = asRecord(parsed);
  if (record === undefined) return undefined;
  const clientId = asString(record["clientId"]);
  if (clientId === undefined || clientId === "") return undefined;
  const config: AtlassianConfig = {
    clientId,
    redirectUri: asString(record["redirectUri"]) ?? DEFAULT_REDIRECT_URI,
    scopes: stringArray(record["scopes"]) ?? DEFAULT_SCOPES,
    legacy3lo: record["legacy3lo"] === true,
  };
  const secret = asString(record["clientSecret"]);
  if (secret !== undefined && secret !== "") config.clientSecret = secret;
  return config;
}

export interface StoredAuth {
  access: string;
  refresh?: string;
  /** Epoch ms when the access token expires. */
  expires?: number;
  /** Atlassian Cloud site id (from accessible-resources). */
  cloudId: string;
  /** e.g. https://acme.atlassian.net */
  siteUrl: string;
  siteName: string;
  /**
   * OAuth client id the tokens were minted for (the ephemeral DCR client in
   * the MCP flow). Absent on legacy 3LO tokens, whose client lives in
   * config.json.
   */
  clientId?: string;
  /** token_endpoint to refresh against (MCP flow; legacy falls back to 3LO). */
  tokenUrl?: string;
  /** Scopes granted at login — the real read-only vs read-write boundary. */
  scopes?: string[];
}

export function authStorePath(): string {
  return join(stateDir("atlassian"), "tokens.json");
}

/** Read stored tokens; undefined when absent/invalid — this is the tool gate. */
export function readAuth(): StoredAuth | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(authStorePath(), "utf8"));
  } catch {
    return undefined;
  }
  const record = asRecord(parsed);
  if (record === undefined) return undefined;
  const access = asString(record["access"]);
  const cloudId = asString(record["cloudId"]);
  const siteUrl = asString(record["siteUrl"]);
  if (access === undefined || cloudId === undefined || siteUrl === undefined) return undefined;
  const auth: StoredAuth = {
    access,
    cloudId,
    siteUrl,
    siteName: asString(record["siteName"]) ?? siteUrl,
  };
  const refresh = asString(record["refresh"]);
  if (refresh !== undefined) auth.refresh = refresh;
  const expires = asNumber(record["expires"]);
  if (expires !== undefined) auth.expires = expires;
  const clientId = asString(record["clientId"]);
  if (clientId !== undefined) auth.clientId = clientId;
  const tokenUrl = asString(record["tokenUrl"]);
  if (tokenUrl !== undefined) auth.tokenUrl = tokenUrl;
  const scopes = stringArray(record["scopes"]);
  if (scopes !== undefined) auth.scopes = scopes;
  return auth;
}

/**
 * Persist tokens to the `0600` store (§6 doctrine: OS keyring OR a 0600 file
 * written atomically). Atlassian stays on the file — see the extension README
 * for the deliberate keyring-vs-0600 decision (T-098). Two properties matter
 * for a secret at rest, and the naive `writeFileSync(path, ..., {mode:0o600})`
 * gives neither on an overwrite: (1) `mode` is honoured only when the file is
 * *created*, so re-saving over a file that already exists with looser perms
 * leaves those perms untouched — `chmodSync` re-asserts `0600` every write;
 * (2) a direct write is non-atomic, so a crash or a concurrent reader can see a
 * truncated token file — write to a sibling temp path then `rename` (atomic on
 * the same filesystem) so a reader only ever sees the whole old or whole new
 * file. The token value is never logged or put in an error message.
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
 * never drops it — rotation-safe.
 */
export function mergeTokens(
  site: Pick<StoredAuth, "cloudId" | "siteUrl" | "siteName"> &
    Partial<Pick<StoredAuth, "clientId" | "tokenUrl" | "scopes">>,
  tokens: OAuthTokens,
): StoredAuth {
  const auth: StoredAuth = {
    access: tokens.access,
    cloudId: site.cloudId,
    siteUrl: site.siteUrl,
    siteName: site.siteName,
  };
  if (tokens.refresh !== undefined) auth.refresh = tokens.refresh;
  if (tokens.expires !== undefined) auth.expires = tokens.expires;
  if (site.clientId !== undefined) auth.clientId = site.clientId;
  if (site.tokenUrl !== undefined) auth.tokenUrl = site.tokenUrl;
  if (site.scopes !== undefined) auth.scopes = site.scopes;
  return auth;
}

/**
 * Whether the stored tokens can write at all (scope-level truth). Tokens
 * without recorded scopes predate scope tracking (legacy 3LO logins, which
 * were always minted with the write scopes) and stay write-capable.
 */
export function tokenAllowsWrite(auth: StoredAuth | undefined): boolean {
  if (auth === undefined) return false;
  if (auth.scopes === undefined) return true;
  return auth.scopes.some((scope) => scope.startsWith("write:"));
}

// ---------------------------------------------------------------------------
// LEGACY classic-REST client (deprecated, `legacy3lo` only — see header note)
// ---------------------------------------------------------------------------

export interface HttpDeps {
  fetchImpl: typeof fetch;
  now: () => number;
}

export interface ApiResult {
  status: number;
  body: unknown;
  auth: StoredAuth;
}

async function refreshStored(deps: HttpDeps, auth: StoredAuth): Promise<StoredAuth> {
  if (auth.refresh === undefined) {
    throw new AtlassianError("Atlassian token expired and no refresh token — run /atlassian login");
  }
  // MCP-flow tokens carry their own client identity; legacy 3LO tokens fall
  // back to the self-registered app in config.json (deprecated).
  // A refresh is a token request, so the MCP flow re-states the RFC 8707
  // resource — otherwise a rotated token could come back with a different
  // (or broader) audience than the one minted at login.
  const mcpFlow = auth.clientId !== undefined;
  let clientId = auth.clientId;
  let clientSecret: string | undefined;
  let tokenUrl = auth.tokenUrl ?? ATLASSIAN_TOKEN_URL;
  if (clientId === undefined) {
    const config = readConfig();
    if (config === undefined) {
      throw new AtlassianError(
        `Atlassian OAuth config missing at ${configPath()} — run /atlassian login`,
      );
    }
    clientId = config.clientId;
    clientSecret = config.clientSecret;
    tokenUrl = ATLASSIAN_TOKEN_URL;
  }
  const tokens = await refreshAuthCodeTokens({
    tokenUrl,
    clientId,
    ...(clientSecret !== undefined ? { clientSecret } : {}),
    ...(mcpFlow ? { extraTokenParams: { resource: MCP_ENDPOINT } } : {}),
    refreshToken: auth.refresh,
    fetchImpl: deps.fetchImpl,
    now: deps.now,
  });
  const next = mergeTokens(auth, tokens);
  writeAuth(next);
  return next;
}

async function send(
  deps: HttpDeps,
  method: string,
  path: string,
  access: string,
  jsonBody?: unknown,
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${access}`,
    Accept: "application/json",
  };
  const init: RequestInit = { method, headers };
  if (jsonBody !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(jsonBody);
  }
  const response = await deps.fetchImpl(`${ATLASSIAN_API_BASE}${path}`, init);
  const body: unknown = await response.json().catch(() => undefined);
  return { status: response.status, body };
}

/** Authenticated request against api.atlassian.com; `pathFor` gets the site. */
export async function apiRequest(
  deps: HttpDeps,
  method: string,
  pathFor: (auth: StoredAuth) => string,
  jsonBody?: unknown,
): Promise<ApiResult> {
  let auth = readAuth();
  if (auth === undefined) {
    throw new AtlassianError("Atlassian: not logged in — run /atlassian login");
  }
  const expiringSoon = auth.expires !== undefined && auth.expires - deps.now() < 60_000;
  if (expiringSoon) auth = await refreshStored(deps, auth);
  let response = await send(deps, method, pathFor(auth), auth.access, jsonBody);
  if (response.status === 401 && auth.refresh !== undefined) {
    auth = await refreshStored(deps, auth);
    response = await send(deps, method, pathFor(auth), auth.access, jsonBody);
  }
  return { status: response.status, body: response.body, auth };
}

export interface AccessibleSite {
  id: string;
  url: string;
  name: string;
}

/** LEGACY post-login site listing — needs a classic-REST-audience 3LO token. */
export async function fetchAccessibleSites(
  deps: HttpDeps,
  access: string,
): Promise<AccessibleSite[]> {
  const response = await deps.fetchImpl(`${ATLASSIAN_API_BASE}/oauth/token/accessible-resources`, {
    method: "GET",
    headers: { Authorization: `Bearer ${access}`, Accept: "application/json" },
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.status !== 200 || !Array.isArray(body)) {
    throw new AtlassianError(`could not list accessible Atlassian sites (HTTP ${response.status})`);
  }
  const sites: AccessibleSite[] = [];
  for (const item of body as unknown[]) {
    const id = asString(get(item, "id"));
    const url = asString(get(item, "url"));
    if (id === undefined || url === undefined) continue;
    sites.push({ id, url, name: asString(get(item, "name")) ?? url });
  }
  return sites;
}

// ---------------------------------------------------------------------------
// MCP requester (streamable-http): initialize → tools/call, refresh on 401
// ---------------------------------------------------------------------------

/** MCP protocol revision advertised during `initialize` (streamable-http era). */
export const MCP_PROTOCOL_VERSION = "2025-03-26";

/**
 * Hard per-request cap (ms) for one MCP RPC — spans the initial POST *and* any
 * SSE read that follows. A hung server, or one that accepts the request but
 * never sends (or holds an event-stream open without) the matching response,
 * must never stall the turn; on expiry the request is aborted and rejects.
 */
export const MCP_TIMEOUT_MS = 15_000;

interface McpSession {
  nextId: number;
  sessionId?: string;
  initialized: boolean;
}

function newSession(): McpSession {
  return { nextId: 1, initialized: false };
}

/** One cached MCP session per deps object (tests get a fresh one per setup). */
const mcpSessions = new WeakMap<HttpDeps, McpSession>();

function sessionFor(deps: HttpDeps): McpSession {
  let session = mcpSessions.get(deps);
  if (session === undefined) {
    session = newSession();
    mcpSessions.set(deps, session);
  }
  return session;
}

/** Parse the `data:` payloads out of an SSE body (one JSON-RPC message each). */
function sseEvents(body: string): string[] {
  const events: string[] = [];
  let data: string[] = [];
  const flush = (): void => {
    if (data.length > 0) {
      events.push(data.join("\n"));
      data = [];
    }
  };
  for (const raw of body.split(/\r?\n/)) {
    if (raw === "") {
      flush();
      continue;
    }
    if (raw.startsWith("data:")) data.push(raw.slice(5).replace(/^ /, ""));
  }
  flush();
  return events;
}

function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The response matching `id`, unwrapped: throws on a JSON-RPC `error`, yields
 * `{ value }` on a `result`, undefined when `message` is some other frame.
 */
function matchResponse(message: unknown, id: number): { value: unknown } | undefined {
  const record = asRecord(message);
  if (record === undefined || record["id"] !== id) return undefined;
  const error = asRecord(record["error"]);
  if (error !== undefined) {
    const code = asNumber(error["code"]) ?? 0;
    const detail = asString(error["message"]) ?? "unknown error";
    throw new AtlassianError(`Atlassian MCP error ${code}: ${detail}`);
  }
  return { value: record["result"] };
}

/**
 * POST one JSON-RPC message to the MCP endpoint and return the matching
 * `result`. The response may be plain JSON or an SSE stream (`data:` events);
 * the SSE case is streamed and returns as soon as the matching response
 * arrives (the spec says a server SHOULD close the stream after responding,
 * but one that holds it open must not hang the tool — the caller-supplied
 * `signal` bounds that, see {@link mcpRpc}). Echoes the server-issued
 * `Mcp-Session-Id`; throws `AtlassianHttpError` on HTTP failure (the 401 case
 * drives token refresh) and `AtlassianError` on a JSON-RPC error.
 */
async function mcpRpcRequest(
  deps: HttpDeps,
  session: McpSession,
  access: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${access}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (session.sessionId !== undefined) headers["Mcp-Session-Id"] = session.sessionId;
  const response = await deps.fetchImpl(MCP_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  const issued = response.headers.get("mcp-session-id");
  if (issued !== null && issued !== "") session.sessionId = issued;
  if (!response.ok) throw new AtlassianHttpError(response.status);
  const id = payload["id"];
  if (typeof id !== "number") return undefined; // notification — 202, no body
  const noResponse = (): AtlassianError =>
    new AtlassianError("Atlassian MCP endpoint returned no response to the request");
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const matched = matchResponse(parseJsonLoose(await response.text()), id);
    if (matched === undefined) throw noResponse();
    return matched.value;
  }
  const scanEvents = (block: string): { value: unknown } | undefined => {
    for (const event of sseEvents(block)) {
      const matched = matchResponse(parseJsonLoose(event), id);
      if (matched !== undefined) return matched;
    }
    return undefined;
  };
  const body = response.body;
  if (body === null) {
    const matched = scanEvents(await response.text());
    if (matched === undefined) throw noResponse();
    return matched.value;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer);
        if (boundary === null) break;
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const matched = scanEvents(`${block}\n`);
        if (matched !== undefined) return matched.value;
      }
    }
    buffer += decoder.decode();
    const matched = scanEvents(buffer);
    if (matched !== undefined) return matched.value;
  } finally {
    // Early return / error: abandon whatever is left of the stream.
    await reader.cancel().catch(() => undefined);
  }
  throw noResponse();
}

/**
 * {@link mcpRpcRequest} under a hard {@link MCP_TIMEOUT_MS} cap. The shared
 * `AbortSignal` cancels the in-flight fetch/stream on expiry (so a real server
 * request is actually torn down, not left dangling), and the race rejects with
 * `AtlassianError` even if the transport ignores the signal. Behaviour on the
 * success path is identical to a bare request.
 */
async function mcpRpc(
  deps: HttpDeps,
  session: McpSession,
  access: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AtlassianError(`Atlassian MCP request timed out after ${MCP_TIMEOUT_MS / 1000}s`));
    }, MCP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      mcpRpcRequest(deps, session, access, payload, controller.signal),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function mcpInitialize(deps: HttpDeps, session: McpSession, access: string): Promise<void> {
  const id = session.nextId;
  session.nextId += 1;
  await mcpRpc(deps, session, access, {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "jardopi-atlassian", version: "0.1.0" },
    },
  });
  await mcpRpc(deps, session, access, { jsonrpc: "2.0", method: "notifications/initialized" });
  session.initialized = true;
}

/** `tools/call` on an initialized session; returns the joined text content. */
async function mcpCallToolRaw(
  deps: HttpDeps,
  session: McpSession,
  access: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  if (!session.initialized) await mcpInitialize(deps, session, access);
  const id = session.nextId;
  session.nextId += 1;
  const result = await mcpRpc(deps, session, access, {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const record = asRecord(result);
  const blocks = asArray(record?.["content"]) ?? [];
  const text = blocks
    .map((block) => asString(get(block, "text")))
    .filter((part): part is string => part !== undefined)
    .join("\n");
  if (record?.["isError"] === true) {
    throw new AtlassianError(
      `Atlassian ${name} failed: ${truncate(text, 400) !== "" ? truncate(text, 400) : "unknown error"}`,
    );
  }
  return text;
}

/**
 * Call one Atlassian MCP tool with the stored auth: proactive refresh when
 * expiring, `cloudId` injected into every call, and a single refresh + retry
 * on 401 (with a fresh MCP session, since the old one was minted under the
 * stale token).
 */
export async function mcpCallTool(
  deps: HttpDeps,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  let auth = readAuth();
  if (auth === undefined) {
    throw new AtlassianError("Atlassian: not logged in — run /atlassian");
  }
  const expiringSoon = auth.expires !== undefined && auth.expires - deps.now() < 60_000;
  if (expiringSoon) auth = await refreshStored(deps, auth);
  const withCloud = { cloudId: auth.cloudId, ...args };
  try {
    return await mcpCallToolRaw(deps, sessionFor(deps), auth.access, name, withCloud);
  } catch (error) {
    if (!(error instanceof AtlassianHttpError) || error.status !== 401) throw error;
    auth = await refreshStored(deps, auth);
    mcpSessions.set(deps, newSession());
    return await mcpCallToolRaw(deps, sessionFor(deps), auth.access, name, withCloud);
  }
}

/** One tool as the live MCP server declares it (`tools/list` inputSchema). */
export interface McpToolSchema {
  name: string;
  description: string;
  required: readonly string[];
  /** Each arg with its JSON-Schema type — so call sites match the exact shape. */
  properties: ReadonlyArray<{ name: string; type: string }>;
}

/** JSON-Schema `type` of a property, coping with arrays/enums/unions. */
function schemaType(prop: unknown): string {
  const type = get(prop, "type");
  if (typeof type === "string") {
    if (type === "array") return `array<${schemaType(get(prop, "items"))}>`;
    return type;
  }
  if (asArray(type) !== undefined) return stringArray(type)?.join("|") ?? "any";
  if (asArray(get(prop, "enum")) !== undefined) return "enum";
  if (asArray(get(prop, "anyOf")) !== undefined || asArray(get(prop, "oneOf")) !== undefined) {
    return "union";
  }
  return "any";
}

async function mcpListToolsRaw(
  deps: HttpDeps,
  session: McpSession,
  access: string,
): Promise<McpToolSchema[]> {
  if (!session.initialized) await mcpInitialize(deps, session, access);
  const id = session.nextId;
  session.nextId += 1;
  const result = await mcpRpc(deps, session, access, {
    jsonrpc: "2.0",
    id,
    method: "tools/list",
    params: {},
  });
  const tools = asArray(get(result, "tools")) ?? [];
  return tools.map((tool) => {
    const schema = get(tool, "inputSchema");
    const required = (asArray(get(schema, "required")) ?? [])
      .map((entry) => asString(entry))
      .filter((entry): entry is string => entry !== undefined);
    const propsRecord = asRecord(get(schema, "properties")) ?? {};
    return {
      name: asString(get(tool, "name")) ?? "?",
      description: asString(get(tool, "description")) ?? "",
      required,
      properties: Object.entries(propsRecord).map(([name, prop]) => ({
        name,
        type: schemaType(prop),
      })),
    };
  });
}

/**
 * The live tool catalogue from the MCP server (`tools/list`) — the authoritative
 * arg schemas, so tool calls are built from ground truth rather than guessed.
 * Uses the stored auth with the same refresh-on-401 retry as `mcpCallTool`.
 */
export async function mcpListTools(deps: HttpDeps): Promise<McpToolSchema[]> {
  let auth = readAuth();
  if (auth === undefined) {
    throw new AtlassianError("Atlassian: not logged in — run /atlassian");
  }
  const expiringSoon = auth.expires !== undefined && auth.expires - deps.now() < 60_000;
  if (expiringSoon) auth = await refreshStored(deps, auth);
  try {
    return await mcpListToolsRaw(deps, sessionFor(deps), auth.access);
  } catch (error) {
    if (!(error instanceof AtlassianHttpError) || error.status !== 401) throw error;
    auth = await refreshStored(deps, auth);
    mcpSessions.set(deps, newSession());
    return await mcpListToolsRaw(deps, sessionFor(deps), auth.access);
  }
}

/** Human-readable dump of the tool catalogue: name + required + all args. */
export function renderToolSchemas(tools: readonly McpToolSchema[]): string {
  if (tools.length === 0) return "Atlassian MCP returned no tools";
  const lines = tools
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((tool) => {
      const reqProps = tool.required.map(
        (name) => `${name}:${tool.properties.find((p) => p.name === name)?.type ?? "any"}`,
      );
      const req = reqProps.length > 0 ? reqProps.join(", ") : "(none)";
      const opt = tool.properties
        .filter((prop) => !tool.required.includes(prop.name))
        .map((prop) => `${prop.name}:${prop.type}`);
      const optPart = opt.length > 0 ? `\n    optional: ${opt.join(", ")}` : "";
      return `• ${tool.name}\n    required: ${req}${optPart}`;
    });
  return [`${tools.length} Atlassian MCP tools:`, ...lines].join("\n");
}

/**
 * Post-login site listing over MCP (`getAccessibleAtlassianResources`) with an
 * explicit just-minted token — this is what fixes custom domains: the cloudId
 * comes from the MCP server itself, never from a classic-REST lookup the
 * MCP-audience token cannot reach.
 */
export async function fetchAccessibleSitesViaMcp(
  deps: HttpDeps,
  access: string,
): Promise<AccessibleSite[]> {
  const text = await mcpCallToolRaw(
    deps,
    newSession(),
    access,
    "getAccessibleAtlassianResources",
    {},
  );
  const body = parseJsonLoose(text);
  const items = asArray(body) ?? asArray(get(body, "results"));
  if (items === undefined) {
    throw new AtlassianError(
      `could not list accessible Atlassian sites via MCP: ${truncate(text, 200)}`,
    );
  }
  const sites: AccessibleSite[] = [];
  for (const item of items) {
    const id = asString(get(item, "id"));
    const url = asString(get(item, "url"));
    if (id === undefined || url === undefined) continue;
    sites.push({ id, url, name: asString(get(item, "name")) ?? url });
  }
  return sites;
}

/**
 * Token-provenance router: MCP-minted tokens carry the DCR `clientId`; legacy
 * self-registered-3LO tokens do not (their client lives in config.json). Each
 * kind is only valid against its own transport (RFC 8707 audience binding).
 */
function useClassicRest(): boolean {
  const auth = readAuth();
  return auth !== undefined && auth.clientId === undefined;
}

/** Compact error out of a Jira/Confluence error body. */
function errorDetail(body: unknown): string {
  const messages = asArray(get(body, "errorMessages"))
    ?.map((m) => asString(m))
    .filter((m): m is string => m !== undefined);
  if (messages !== undefined && messages.length > 0) return messages.join("; ");
  const errors = asRecord(get(body, "errors"));
  if (errors !== undefined) {
    const pairs = Object.entries(errors)
      .map(([key, value]) => `${key}: ${asString(value) ?? "invalid"}`)
      .join("; ");
    if (pairs !== "") return pairs;
  }
  return asString(get(body, "message")) ?? "";
}

function apiError(context: string, result: ApiResult): AtlassianError {
  const detail = errorDetail(result.body);
  return new AtlassianError(
    `${context} failed (HTTP ${result.status})${detail !== "" ? `: ${detail}` : ""}`,
  );
}

// ---------------------------------------------------------------------------
// Text codecs: ADF (Jira rich text) and Confluence storage format
// ---------------------------------------------------------------------------

/** Plain text (blank-line paragraphs) → minimal Atlassian Document Format. */
export function textToAdf(text: string): Record<string, unknown> {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => ({ type: "paragraph", content: [{ type: "text", text: part }] }));
  return {
    type: "doc",
    version: 1,
    content: paragraphs.length > 0 ? paragraphs : [{ type: "paragraph", content: [] }],
  };
}

const ADF_BLOCKS = new Set([
  "doc",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "panel",
  "table",
  "tableRow",
  "expand",
]);

/** Flatten an ADF document to plain text (token-lean, structure-lossy). */
export function adfToText(node: unknown): string {
  const record = asRecord(node);
  if (record === undefined) return "";
  const type = asString(record["type"]);
  if (type === "hardBreak") return "\n";
  const text = asString(record["text"]);
  if (text !== undefined) return text;
  if (type === "mention" || type === "emoji") {
    return asString(get(record, "attrs", "text")) ?? "";
  }
  const content = asArray(record["content"]);
  if (content === undefined) return "";
  const parts = content.map((child) => adfToText(child)).filter((part) => part !== "");
  return parts.join(ADF_BLOCKS.has(type ?? "") ? "\n" : "");
}

/** Confluence storage format (XHTML) → plain text. */
export function storageToText(html: string): string {
  return html
    .replace(/<\/(p|h[1-6]|li|tr|div|td|th)>/gi, "\n")
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function truncate(text: string, max = 1500): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}… (+${text.length - max} more chars)`;
}

/** Clip one inline field to `max`, trailing ellipsis only (no char count). */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Hard ceiling on the text ANY op returns to the model. The per-op renderers
 * already bound their own output (compact lines, capped fields); this is the
 * final backstop so an unexpected server shape can never dump an unbounded
 * payload into the turn (guards against a raw result reaching the model).
 */
export const MAX_RESULT_CHARS = 8000;

export function boundResult(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n… (truncated ${text.length - MAX_RESULT_CHARS} more chars)`;
}

// ---------------------------------------------------------------------------
// Jira ops — MCP tools by default; classic REST only on the legacy3lo path.
// MCP tool names/arg shapes follow github.com/atlassian/atlassian-mcp-server;
// a live pilot against mcp.atlassian.com must confirm them (see README).
// ---------------------------------------------------------------------------

/** Max rows any search op renders, whatever the server returns — defends the
 * model-facing output against a server that ignores `maxResults`. */
const SEARCH_RESULT_CAP = 25;
/** Per-row cap for a free-text field (issue summary / page title). */
const LINE_FIELD_MAX = 120;

const JIRA_SEARCH_FIELDS = "summary,status,assignee,issuetype,priority,updated";
const JIRA_ISSUE_FIELDS =
  "summary,description,status,assignee,reporter,priority,issuetype,labels,created,updated,comment";

function jiraPath(auth: StoredAuth, rest: string): string {
  return `/ex/jira/${auth.cloudId}/rest/api/3${rest}`;
}

function wikiPath(auth: StoredAuth, rest: string): string {
  return `/ex/confluence/${auth.cloudId}/wiki/rest/api${rest}`;
}

/** Compact one-line-per-issue rendering of a Jira search result body. */
function renderIssueSearch(body: unknown): string {
  const issues = asArray(get(body, "issues")) ?? [];
  if (issues.length === 0) return "no issues match";
  const shown = issues.slice(0, SEARCH_RESULT_CAP);
  const lines = shown.map((issue) => {
    const key = asString(get(issue, "key")) ?? "?";
    const fields = get(issue, "fields");
    const status = asString(get(fields, "status", "name")) ?? "?";
    const type = asString(get(fields, "issuetype", "name"));
    const summary = clip(asString(get(fields, "summary")) ?? "", LINE_FIELD_MAX);
    const assignee = asString(get(fields, "assignee", "displayName"));
    const typePart = type !== undefined ? ` ${type}` : "";
    const assigneePart = assignee !== undefined ? `  @${assignee}` : "";
    return `${key}  [${status}]${typePart}  ${summary}${assigneePart}`;
  });
  const head =
    issues.length > shown.length
      ? `${issues.length} issue(s) (showing ${shown.length})`
      : `${issues.length} issue(s)`;
  return [head, ...lines].join("\n");
}

export async function jiraSearch(deps: HttpDeps, jql: string, limit: number): Promise<string> {
  if (useClassicRest()) {
    const query = new URLSearchParams({
      jql,
      maxResults: String(limit),
      fields: JIRA_SEARCH_FIELDS,
    });
    const result = await apiRequest(deps, "GET", (auth) => jiraPath(auth, `/search/jql?${query}`));
    if (result.status !== 200) throw apiError("Jira search", result);
    return renderIssueSearch(result.body);
  }
  const text = await mcpCallTool(deps, "searchJiraIssuesUsingJql", {
    jql,
    maxResults: limit,
    fields: JIRA_SEARCH_FIELDS.split(","),
    // Required by the live Rovo MCP server: "issues" returns the matched
    // issues (vs "count" = totals only, "all" = issues + counts).
    searchResultMode: "issues",
  });
  const body = parseJsonLoose(text);
  return body === undefined ? truncate(text) : renderIssueSearch(body);
}

/** Compact multi-line rendering of one issue body (ADF description flattened). */
/** A Jira rich-text field may arrive as ADF (object) or already-rendered text. */
function adfOrText(node: unknown): string {
  return typeof node === "string" ? node : adfToText(node);
}

/** The comment thread on an issue (`fields.comment.comments`), newest last. */
function renderComments(fields: unknown): string[] {
  const comments = asArray(get(fields, "comment", "comments")) ?? [];
  if (comments.length === 0) return [];
  const shown = comments.slice(-10);
  const omitted = comments.length - shown.length;
  const head =
    omitted > 0
      ? `comments (${comments.length}, showing last ${shown.length}):`
      : `comments (${comments.length}):`;
  const lines = ["", head];
  for (const comment of shown) {
    const author = asString(get(comment, "author", "displayName")) ?? "?";
    const created = asString(get(comment, "created"));
    const when = created !== undefined ? ` (${created.slice(0, 10)})` : "";
    lines.push(`— ${author}${when}: ${truncate(adfOrText(get(comment, "body")), 600)}`);
  }
  return lines;
}

/** Status transitions from the changelog — answers "who moved/approved it". */
function renderStatusHistory(body: unknown): string[] {
  const histories = asArray(get(body, "changelog", "histories")) ?? [];
  const rows: string[] = [];
  for (const history of histories) {
    for (const item of asArray(get(history, "items")) ?? []) {
      if (asString(get(item, "field")) !== "status") continue;
      const author = asString(get(history, "author", "displayName")) ?? "?";
      const created = asString(get(history, "created"));
      const when = created !== undefined ? ` (${created.slice(0, 10)})` : "";
      const from = asString(get(item, "fromString")) ?? "?";
      const to = asString(get(item, "toString")) ?? "?";
      rows.push(`— ${author}${when}: ${from} → ${to}`);
    }
  }
  return rows.length === 0 ? [] : ["", "status history (who moved it):", ...rows.slice(-8)];
}

function renderIssue(key: string, body: unknown): string {
  const fields = get(body, "fields");
  const type = asString(get(fields, "issuetype", "name")) ?? "?";
  const status = asString(get(fields, "status", "name")) ?? "?";
  const priority = asString(get(fields, "priority", "name"));
  const assignee = asString(get(fields, "assignee", "displayName")) ?? "unassigned";
  const reporter = asString(get(fields, "reporter", "displayName"));
  const labels = stringArray(get(fields, "labels")) ?? [];
  const updated = asString(get(fields, "updated"));
  const lines = [
    `${key}  ${type}  [${status}]${priority !== undefined ? `  prio: ${priority}` : ""}`,
    `summary: ${asString(get(fields, "summary")) ?? ""}`,
    `assignee: ${assignee}${reporter !== undefined ? `  reporter: ${reporter}` : ""}`,
  ];
  if (labels.length > 0) lines.push(`labels: ${labels.join(", ")}`);
  if (updated !== undefined) lines.push(`updated: ${updated.slice(0, 10)}`);
  const description = truncate(adfOrText(get(fields, "description")), 1200);
  if (description !== "") lines.push("---", description);
  lines.push(...renderComments(fields), ...renderStatusHistory(body));
  return lines.join("\n");
}

export async function jiraGetIssue(deps: HttpDeps, key: string): Promise<string> {
  if (useClassicRest()) {
    const result = await apiRequest(deps, "GET", (auth) =>
      jiraPath(
        auth,
        `/issue/${encodeURIComponent(key)}?fields=${JIRA_ISSUE_FIELDS}&expand=changelog`,
      ),
    );
    if (result.status === 404) throw new AtlassianError(`Jira issue ${key} not found`);
    if (result.status !== 200) throw apiError(`Jira get_issue ${key}`, result);
    return renderIssue(key, result.body);
  }
  const text = await mcpCallTool(deps, "getJiraIssue", {
    issueIdOrKey: key,
    fields: JIRA_ISSUE_FIELDS.split(","),
    // changelog carries the status-transition history (who approved/moved it).
    // `expand` is a comma-separated STRING here, not an array (server-validated).
    expand: "changelog",
  });
  const body = parseJsonLoose(text);
  return body === undefined ? truncate(text) : renderIssue(key, body);
}

export interface CreateIssueArgs {
  project: string;
  summary: string;
  issueType: string;
  description?: string;
}

export async function jiraCreateIssue(deps: HttpDeps, args: CreateIssueArgs): Promise<string> {
  if (useClassicRest()) {
    const fields: Record<string, unknown> = {
      project: { key: args.project },
      summary: args.summary,
      issuetype: { name: args.issueType },
    };
    if (args.description !== undefined) fields["description"] = textToAdf(args.description);
    const result = await apiRequest(deps, "POST", (auth) => jiraPath(auth, "/issue"), { fields });
    if (result.status !== 201 && result.status !== 200) throw apiError("Jira create_issue", result);
    const key = asString(get(result.body, "key")) ?? "?";
    return `created ${key}  ${result.auth.siteUrl}/browse/${key}`;
  }
  const text = await mcpCallTool(deps, "createJiraIssue", {
    projectKey: args.project,
    issueTypeName: args.issueType,
    summary: args.summary,
    ...(args.description !== undefined ? { description: args.description } : {}),
  });
  const key = asString(get(parseJsonLoose(text), "key"));
  const siteUrl = readAuth()?.siteUrl;
  return key !== undefined && siteUrl !== undefined
    ? `created ${key}  ${siteUrl}/browse/${key}`
    : `created issue: ${truncate(text, 300)}`;
}

export interface UpdateIssueArgs {
  summary?: string;
  description?: string;
  fields?: Record<string, unknown>;
}

export async function jiraUpdateIssue(
  deps: HttpDeps,
  key: string,
  args: UpdateIssueArgs,
): Promise<string> {
  const fields: Record<string, unknown> = { ...args.fields };
  if (args.summary !== undefined) fields["summary"] = args.summary;
  if (args.description !== undefined) fields["description"] = textToAdf(args.description);
  if (Object.keys(fields).length === 0) {
    throw new AtlassianError(
      "update_issue: nothing to update — pass summary, description, or fields",
    );
  }
  if (useClassicRest()) {
    const result = await apiRequest(
      deps,
      "PUT",
      (auth) => jiraPath(auth, `/issue/${encodeURIComponent(key)}`),
      { fields },
    );
    if (result.status !== 204 && result.status !== 200) {
      throw apiError(`Jira update_issue ${key}`, result);
    }
    return `updated ${key}`;
  }
  await mcpCallTool(deps, "editJiraIssue", { issueIdOrKey: key, fields });
  return `updated ${key}`;
}

/** Resolve a transition name-or-id against the issue's available transitions. */
function pickTransition(
  transitions: unknown[],
  key: string,
  transition: string,
): { id: string; target: string } {
  const wanted = transition.toLowerCase();
  const match = transitions.find((t) => {
    const id = asString(get(t, "id"));
    const name = asString(get(t, "name"));
    return id === transition || name?.toLowerCase() === wanted;
  });
  if (match === undefined) {
    const names = transitions
      .map((t) => asString(get(t, "name")))
      .filter((name): name is string => name !== undefined);
    throw new AtlassianError(
      `no transition "${transition}" for ${key} — available: ${names.join(", ") || "none"}`,
    );
  }
  return {
    id: asString(get(match, "id")) ?? transition,
    target: asString(get(match, "to", "name")) ?? asString(get(match, "name")) ?? transition,
  };
}

export async function jiraTransition(
  deps: HttpDeps,
  key: string,
  transition: string,
): Promise<string> {
  if (useClassicRest()) {
    const listing = await apiRequest(deps, "GET", (auth) =>
      jiraPath(auth, `/issue/${encodeURIComponent(key)}/transitions`),
    );
    if (listing.status !== 200) throw apiError(`Jira transitions for ${key}`, listing);
    const transitions = asArray(get(listing.body, "transitions")) ?? [];
    const picked = pickTransition(transitions, key, transition);
    const result = await apiRequest(
      deps,
      "POST",
      (auth) => jiraPath(auth, `/issue/${encodeURIComponent(key)}/transitions`),
      { transition: { id: picked.id } },
    );
    if (result.status !== 204 && result.status !== 200) {
      throw apiError(`Jira transition ${key}`, result);
    }
    return `${key} transitioned to ${picked.target}`;
  }
  const listing = await mcpCallTool(deps, "getTransitionsForJiraIssue", { issueIdOrKey: key });
  const transitions = asArray(get(parseJsonLoose(listing), "transitions")) ?? [];
  const picked = pickTransition(transitions, key, transition);
  await mcpCallTool(deps, "transitionJiraIssue", {
    issueIdOrKey: key,
    transition: { id: picked.id },
  });
  return `${key} transitioned to ${picked.target}`;
}

export async function jiraComment(deps: HttpDeps, key: string, body: string): Promise<string> {
  if (useClassicRest()) {
    const result = await apiRequest(
      deps,
      "POST",
      (auth) => jiraPath(auth, `/issue/${encodeURIComponent(key)}/comment`),
      { body: textToAdf(body) },
    );
    if (result.status !== 201 && result.status !== 200) {
      throw apiError(`Jira comment on ${key}`, result);
    }
    return `commented on ${key}`;
  }
  await mcpCallTool(deps, "addCommentToJiraIssue", { issueIdOrKey: key, commentBody: body });
  return `commented on ${key}`;
}

// ---------------------------------------------------------------------------
// Confluence ops
// ---------------------------------------------------------------------------

/** Compact one-line-per-page rendering of a CQL search result body. */
function renderPageSearch(body: unknown): string {
  const results = asArray(get(body, "results")) ?? [];
  if (results.length === 0) return "no content matches";
  const shown = results.slice(0, SEARCH_RESULT_CAP);
  const lines = shown.map((item) => {
    const id = asString(get(item, "id")) ?? "?";
    const title = clip(asString(get(item, "title")) ?? "", LINE_FIELD_MAX);
    const space = asString(get(item, "space", "key"));
    const when = asString(get(item, "version", "when")) ?? asString(get(item, "lastModified"));
    const spacePart = space !== undefined ? `  (${space})` : "";
    const whenPart = when !== undefined ? `  ${when.slice(0, 10)}` : "";
    return `${id}  ${title}${spacePart}${whenPart}`;
  });
  const head =
    results.length > shown.length
      ? `${results.length} page(s) (showing ${shown.length})`
      : `${results.length} page(s)`;
  return [head, ...lines].join("\n");
}

export async function confluenceSearch(
  deps: HttpDeps,
  cql: string,
  limit: number,
): Promise<string> {
  if (useClassicRest()) {
    const query = new URLSearchParams({ cql, limit: String(limit), expand: "space,version" });
    const result = await apiRequest(deps, "GET", (auth) =>
      wikiPath(auth, `/content/search?${query}`),
    );
    if (result.status !== 200) throw apiError("Confluence search", result);
    return renderPageSearch(result.body);
  }
  const text = await mcpCallTool(deps, "searchConfluenceUsingCql", { cql, limit });
  const body = parseJsonLoose(text);
  return body === undefined ? truncate(text) : renderPageSearch(body);
}

/** Compact page rendering; body may be storage (v1) or ADF (v2) shaped. */
function renderPage(id: string, body: unknown): string {
  const title = asString(get(body, "title")) ?? "";
  const space = asString(get(body, "space", "key"));
  const version = asNumber(get(body, "version", "number"));
  const when =
    asString(get(body, "version", "when")) ?? asString(get(body, "version", "createdAt"));
  const storage =
    asString(get(body, "body", "storage", "value")) ?? asString(get(body, "body", "view", "value"));
  const adf = asString(get(body, "body", "atlas_doc_format", "value"));
  const content =
    storage !== undefined
      ? storageToText(storage)
      : adf !== undefined
        ? adfToText(parseJsonLoose(adf))
        : "";
  const lines = [
    `${id}  ${title}${space !== undefined ? `  (${space})` : ""}${version !== undefined ? `  v${version}` : ""}`,
  ];
  if (when !== undefined) lines.push(`updated: ${when.slice(0, 10)}`);
  const text = truncate(content, 1500);
  if (text !== "") lines.push("---", text);
  return lines.join("\n");
}

export async function confluenceGetPage(deps: HttpDeps, id: string): Promise<string> {
  if (useClassicRest()) {
    const result = await apiRequest(deps, "GET", (auth) =>
      wikiPath(auth, `/content/${encodeURIComponent(id)}?expand=body.storage,version,space`),
    );
    if (result.status === 404) throw new AtlassianError(`Confluence page ${id} not found`);
    if (result.status !== 200) throw apiError(`Confluence get_page ${id}`, result);
    return renderPage(id, result.body);
  }
  const text = await mcpCallTool(deps, "getConfluencePage", { pageId: id });
  const body = parseJsonLoose(text);
  return body === undefined ? truncate(text) : renderPage(id, body);
}

export interface CreatePageArgs {
  space: string;
  title: string;
  /** Confluence storage format (plain text is valid storage). */
  body: string;
  parent?: string;
}

export async function confluenceCreatePage(deps: HttpDeps, args: CreatePageArgs): Promise<string> {
  if (useClassicRest()) {
    const payload: Record<string, unknown> = {
      type: "page",
      title: args.title,
      space: { key: args.space },
      body: { storage: { value: args.body, representation: "storage" } },
    };
    if (args.parent !== undefined) payload["ancestors"] = [{ id: args.parent }];
    const result = await apiRequest(deps, "POST", (auth) => wikiPath(auth, "/content"), payload);
    if (result.status !== 200 && result.status !== 201)
      throw apiError("Confluence create_page", result);
    const id = asString(get(result.body, "id")) ?? "?";
    const webui = asString(get(result.body, "_links", "webui"));
    const link = webui !== undefined ? `  ${result.auth.siteUrl}/wiki${webui}` : "";
    return `created page ${id} "${args.title}"${link}`;
  }
  const text = await mcpCallTool(deps, "createConfluencePage", {
    spaceId: args.space,
    title: args.title,
    body: args.body,
    ...(args.parent !== undefined ? { parentId: args.parent } : {}),
  });
  const id = asString(get(parseJsonLoose(text), "id"));
  return id !== undefined
    ? `created page ${id} "${args.title}"`
    : `created page: ${truncate(text, 300)}`;
}

export interface UpdatePageArgs {
  title?: string;
  /** Confluence storage format (plain text is valid storage). */
  body?: string;
}

export async function confluenceUpdatePage(
  deps: HttpDeps,
  id: string,
  args: UpdatePageArgs,
): Promise<string> {
  if (args.title === undefined && args.body === undefined) {
    throw new AtlassianError("update_page: nothing to update — pass title or body");
  }
  if (!useClassicRest()) {
    // The MCP updateConfluencePage tool marks `body` required — a title-only
    // update would 400 (-32602). Fail with a clear message instead.
    if (args.body === undefined) {
      throw new AtlassianError(
        "update_page over MCP requires body (the updateConfluencePage tool marks it required) — pass the full new page body",
      );
    }
    await mcpCallTool(deps, "updateConfluencePage", {
      pageId: id,
      body: args.body,
      ...(args.title !== undefined ? { title: args.title } : {}),
    });
    return `updated page ${id}`;
  }
  const current = await apiRequest(deps, "GET", (auth) =>
    wikiPath(auth, `/content/${encodeURIComponent(id)}?expand=version`),
  );
  if (current.status === 404) throw new AtlassianError(`Confluence page ${id} not found`);
  if (current.status !== 200) throw apiError(`Confluence get_page ${id}`, current);
  const currentTitle = asString(get(current.body, "title"));
  const nextVersion = (asNumber(get(current.body, "version", "number")) ?? 0) + 1;
  const payload: Record<string, unknown> = {
    type: asString(get(current.body, "type")) ?? "page",
    title: args.title ?? currentTitle ?? "",
    version: { number: nextVersion },
  };
  if (args.body !== undefined) {
    payload["body"] = { storage: { value: args.body, representation: "storage" } };
  }
  const result = await apiRequest(
    deps,
    "PUT",
    (auth) => wikiPath(auth, `/content/${encodeURIComponent(id)}`),
    payload,
  );
  if (result.status !== 200) throw apiError(`Confluence update_page ${id}`, result);
  return `updated page ${id} to v${nextVersion}`;
}
