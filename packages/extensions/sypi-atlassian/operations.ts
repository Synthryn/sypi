import { asArray, asNumber, asRecord, asString, get, stringArray } from "./json.ts";
import { mcpCallTool, parseJsonLoose } from "./mcp.ts";
import { AtlassianError, readAuth, type HttpDeps } from "./state.ts";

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
