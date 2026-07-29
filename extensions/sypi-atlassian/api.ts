/**
 * sypi-atlassian/api: token store, MCP client, and the Jira/Confluence
 * operations behind the `atlassian` tool.
 *
 * Ops call Atlassian's hosted MCP server over MCP's streamable-http
 * transport, never the classic Cloud REST API — login mints tokens
 * audience-bound to the MCP resource (RFC 8707), invalid for classic REST.
 * Dynamic client registration is the only way this extension authenticates:
 * nothing here reads a client id or secret the user had to obtain.
 *
 * All state lives under `~/.pi/agent/sypi/atlassian/`. Every network call
 * goes through an injected `fetch`, so tests run fully offline.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../core/paths.ts";
import type { OAuthTokens } from "../../core/oauth-device.ts";
import { refreshAuthCodeTokens } from "../../core/oauth-code.ts";
import { CredentialStoreUnavailableError, type CredentialStore } from "../../core/credentials.ts";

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
// Withdrawn self-registered-app state: purged, never read
// ---------------------------------------------------------------------------

/** Where the withdrawn path kept its user-supplied client id and settings. */
export function configPath(): string {
  return join(stateDir("atlassian"), "config.json");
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
export async function purgeSelfRegisteredCredentials(store: CredentialStore): Promise<PurgeReport> {
  const report: PurgeReport = { configFile: false, keyringSecret: false, tokens: false };
  if (existsSync(configPath())) {
    rmSync(configPath(), { force: true });
    report.configFile = true;
  }
  try {
    report.keyringSecret = await store.delete(CREDENTIAL_SERVICE, RETIRED_SECRET_ACCOUNT);
  } catch (error) {
    if (!(error instanceof CredentialStoreUnavailableError)) throw error;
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
  return join(stateDir("atlassian"), "tokens.json");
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
  tokens: OAuthTokens,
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
  store: CredentialStore;
}

async function refreshStored(deps: HttpDeps, auth: StoredAuth): Promise<StoredAuth> {
  if (auth.refresh === undefined) {
    throw new AtlassianError("Atlassian token expired and no refresh token — run /atlassian login");
  }
  // A refresh is a token request, so it re-states the RFC 8707 resource;
  // otherwise a rotated token could come back with a different (or broader)
  // audience than the one minted at login.
  const tokens = await refreshAuthCodeTokens({
    tokenUrl: auth.tokenUrl,
    clientId: auth.clientId,
    extraTokenParams: { resource: MCP_ENDPOINT },
    refreshToken: auth.refresh,
    fetchImpl: deps.fetchImpl,
    now: deps.now,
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

// ---------------------------------------------------------------------------
// MCP requester (streamable-http): initialize → tools/call, refresh on 401
// ---------------------------------------------------------------------------

/** MCP protocol revision advertised during `initialize` (streamable-http era). */
export const MCP_PROTOCOL_VERSION = "2025-03-26";

/**
 * Hard per-request cap (ms) for one MCP RPC: spans the initial POST and any
 * SSE read that follows, so a server that never sends the matching response
 * can never stall the turn; on expiry the request is aborted and rejects.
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
 * `result`. Handles both a plain-JSON response and an SSE stream, returning
 * as soon as the matching response arrives.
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
  if (typeof id !== "number") return undefined; // notification: 202, no body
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
 * `AbortSignal` tears down the in-flight fetch/stream on expiry, and the race
 * rejects even if the transport ignores the signal.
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
      clientInfo: { name: "sypi-atlassian", version: "0.1.0" },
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
 * on 401 with a fresh MCP session.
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
  /** Each arg with its JSON-Schema type, so call sites match the exact shape. */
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
 * The live tool catalogue from the MCP server (`tools/list`): the authoritative
 * arg schemas, so tool calls are built from ground truth rather than guessed.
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
 * Post-login site listing over MCP (`getAccessibleAtlassianResources`): the
 * cloudId comes from the MCP server itself, never from a classic-REST lookup
 * the MCP-audience token cannot reach.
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
 * Hard ceiling on the text ANY op returns to the model: the final backstop
 * so an unexpected server shape can never dump an unbounded payload.
 */
export const MAX_RESULT_CHARS = 8000;

export function boundResult(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n… (truncated ${text.length - MAX_RESULT_CHARS} more chars)`;
}

// ---------------------------------------------------------------------------
// Jira ops. MCP tool names/arg shapes follow
// github.com/atlassian/atlassian-mcp-server; a live pilot against
// mcp.atlassian.com must confirm them (see README).
// ---------------------------------------------------------------------------

/** Max rows any search op renders, defending the model-facing output against
 * a server that ignores `maxResults`. */
const SEARCH_RESULT_CAP = 25;
/** Per-row cap for a free-text field (issue summary / page title). */
const LINE_FIELD_MAX = 120;

const JIRA_SEARCH_FIELDS = "summary,status,assignee,issuetype,priority,updated";
const JIRA_ISSUE_FIELDS =
  "summary,description,status,assignee,reporter,priority,issuetype,labels,created,updated,comment";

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

/** Status transitions from the changelog: answers "who moved/approved it". */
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
  // The MCP updateConfluencePage tool marks `body` required; a title-only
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
