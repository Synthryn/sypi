/**
 * jardopi-atlassian/api — config + token store, authed HTTP client, and the
 * Jira/Confluence operations behind the `atlassian` tool.
 *
 * Direct Atlassian Cloud REST calls (no MCP process, no SDK). All state lives
 * under `~/.pi/agent/jardopi/atlassian/` (L3). Every network call goes through
 * an injected `fetch`, so tests run fully offline. Output is compact text —
 * never raw JSON dumps.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refreshAuthCodeTokens, stateDir, type OAuthTokens } from "../../core/index.ts";

export const ATLASSIAN_AUTH_URL = "https://auth.atlassian.com/authorize";
export const ATLASSIAN_TOKEN_URL = "https://auth.atlassian.com/oauth/token";
export const ATLASSIAN_API_BASE = "https://api.atlassian.com";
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
   * DEPRECATED escape hatch (T-088 rollout): set `"legacy3lo": true` to make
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

export function writeAuth(auth: StoredAuth): void {
  writeFileSync(authStorePath(), `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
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
// Authed HTTP client (injected fetch; refresh on expiry and once on 401)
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
  // back to the self-registered app in config.json (deprecated, T-088).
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

/** List the Atlassian Cloud sites this token can access (post-login step). */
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

// ---------------------------------------------------------------------------
// Jira ops
// ---------------------------------------------------------------------------

const JIRA_SEARCH_FIELDS = "summary,status,assignee,issuetype,priority,updated";
const JIRA_ISSUE_FIELDS =
  "summary,description,status,assignee,reporter,priority,issuetype,labels,created,updated";

function jiraPath(auth: StoredAuth, rest: string): string {
  return `/ex/jira/${auth.cloudId}/rest/api/3${rest}`;
}

function wikiPath(auth: StoredAuth, rest: string): string {
  return `/ex/confluence/${auth.cloudId}/wiki/rest/api${rest}`;
}

export async function jiraSearch(deps: HttpDeps, jql: string, limit: number): Promise<string> {
  const query = new URLSearchParams({
    jql,
    maxResults: String(limit),
    fields: JIRA_SEARCH_FIELDS,
  });
  const result = await apiRequest(deps, "GET", (auth) => jiraPath(auth, `/search/jql?${query}`));
  if (result.status !== 200) throw apiError("Jira search", result);
  const issues = asArray(get(result.body, "issues")) ?? [];
  if (issues.length === 0) return "no issues match";
  const lines = issues.map((issue) => {
    const key = asString(get(issue, "key")) ?? "?";
    const fields = get(issue, "fields");
    const status = asString(get(fields, "status", "name")) ?? "?";
    const type = asString(get(fields, "issuetype", "name"));
    const summary = asString(get(fields, "summary")) ?? "";
    const assignee = asString(get(fields, "assignee", "displayName"));
    const typePart = type !== undefined ? ` ${type}` : "";
    const assigneePart = assignee !== undefined ? `  @${assignee}` : "";
    return `${key}  [${status}]${typePart}  ${summary}${assigneePart}`;
  });
  return [`${issues.length} issue(s)`, ...lines].join("\n");
}

export async function jiraGetIssue(deps: HttpDeps, key: string): Promise<string> {
  const result = await apiRequest(deps, "GET", (auth) =>
    jiraPath(auth, `/issue/${encodeURIComponent(key)}?fields=${JIRA_ISSUE_FIELDS}`),
  );
  if (result.status === 404) throw new AtlassianError(`Jira issue ${key} not found`);
  if (result.status !== 200) throw apiError(`Jira get_issue ${key}`, result);
  const fields = get(result.body, "fields");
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
  const description = truncate(adfToText(get(fields, "description")), 1200);
  if (description !== "") lines.push("---", description);
  return lines.join("\n");
}

export interface CreateIssueArgs {
  project: string;
  summary: string;
  issueType: string;
  description?: string;
}

export async function jiraCreateIssue(deps: HttpDeps, args: CreateIssueArgs): Promise<string> {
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

export async function jiraTransition(
  deps: HttpDeps,
  key: string,
  transition: string,
): Promise<string> {
  const listing = await apiRequest(deps, "GET", (auth) =>
    jiraPath(auth, `/issue/${encodeURIComponent(key)}/transitions`),
  );
  if (listing.status !== 200) throw apiError(`Jira transitions for ${key}`, listing);
  const transitions = asArray(get(listing.body, "transitions")) ?? [];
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
  const id = asString(get(match, "id")) ?? transition;
  const result = await apiRequest(
    deps,
    "POST",
    (auth) => jiraPath(auth, `/issue/${encodeURIComponent(key)}/transitions`),
    { transition: { id } },
  );
  if (result.status !== 204 && result.status !== 200) {
    throw apiError(`Jira transition ${key}`, result);
  }
  const target = asString(get(match, "to", "name")) ?? asString(get(match, "name")) ?? transition;
  return `${key} transitioned to ${target}`;
}

export async function jiraComment(deps: HttpDeps, key: string, body: string): Promise<string> {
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

// ---------------------------------------------------------------------------
// Confluence ops
// ---------------------------------------------------------------------------

export async function confluenceSearch(
  deps: HttpDeps,
  cql: string,
  limit: number,
): Promise<string> {
  const query = new URLSearchParams({ cql, limit: String(limit), expand: "space,version" });
  const result = await apiRequest(deps, "GET", (auth) =>
    wikiPath(auth, `/content/search?${query}`),
  );
  if (result.status !== 200) throw apiError("Confluence search", result);
  const results = asArray(get(result.body, "results")) ?? [];
  if (results.length === 0) return "no content matches";
  const lines = results.map((item) => {
    const id = asString(get(item, "id")) ?? "?";
    const title = asString(get(item, "title")) ?? "";
    const space = asString(get(item, "space", "key"));
    const when = asString(get(item, "version", "when"));
    const spacePart = space !== undefined ? `  (${space})` : "";
    const whenPart = when !== undefined ? `  ${when.slice(0, 10)}` : "";
    return `${id}  ${title}${spacePart}${whenPart}`;
  });
  return [`${results.length} page(s)`, ...lines].join("\n");
}

export async function confluenceGetPage(deps: HttpDeps, id: string): Promise<string> {
  const result = await apiRequest(deps, "GET", (auth) =>
    wikiPath(auth, `/content/${encodeURIComponent(id)}?expand=body.storage,version,space`),
  );
  if (result.status === 404) throw new AtlassianError(`Confluence page ${id} not found`);
  if (result.status !== 200) throw apiError(`Confluence get_page ${id}`, result);
  const title = asString(get(result.body, "title")) ?? "";
  const space = asString(get(result.body, "space", "key"));
  const version = asNumber(get(result.body, "version", "number"));
  const when = asString(get(result.body, "version", "when"));
  const storage = asString(get(result.body, "body", "storage", "value")) ?? "";
  const lines = [
    `${id}  ${title}${space !== undefined ? `  (${space})` : ""}${version !== undefined ? `  v${version}` : ""}`,
  ];
  if (when !== undefined) lines.push(`updated: ${when.slice(0, 10)}`);
  const text = truncate(storageToText(storage), 1500);
  if (text !== "") lines.push("---", text);
  return lines.join("\n");
}

export interface CreatePageArgs {
  space: string;
  title: string;
  /** Confluence storage format (plain text is valid storage). */
  body: string;
  parent?: string;
}

export async function confluenceCreatePage(deps: HttpDeps, args: CreatePageArgs): Promise<string> {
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
