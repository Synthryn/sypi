/**
 * sypi-tracker/github: the GitHub Issues backend, driving the user's own
 * installed GitHub CLI (`gh`) with plain argv spawns. Auth stays entirely
 * with `gh auth login` — this module never sees, stores, or asks for a
 * credential; a missing or unauthenticated `gh` surfaces as a remedy line.
 */
import {
  boundText,
  TrackerError,
  type BackendDeps,
  type BackendFactory,
  type IssueCreate,
  type IssuePatch,
  type RunResult,
} from "./backend.ts";

/** JSON fields requested per op — the compact renderers read exactly these. */
const LIST_FIELDS = "number,title,state,labels,assignees,updatedAt";
const VIEW_FIELDS = "number,title,state,body,labels,assignees,url,comments";

const TITLE_CLIP = 100;
const BODY_CLIP = 2000;
const COMMENT_CLIP = 200;
const COMMENT_TAIL = 3;

export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** `#42` and `42` both name an issue; `gh` wants the bare number. */
export function normalizeIssueId(id: string): string {
  const bare = id.trim().replace(/^#/, "");
  if (!/^\d+$/.test(bare)) {
    throw new TrackerError(`"${id}" is not an issue number - pass the numeric id, e.g. 42 or #42`);
  }
  return bare;
}

function repoArgs(repo: string | undefined): string[] {
  return repo === undefined || repo === "" ? [] : ["--repo", repo];
}

export function ghSearchArgs(query: string, limit: number, repo: string | undefined): string[] {
  return [
    "issue",
    "list",
    "--search",
    query,
    "--state",
    "all",
    "--limit",
    String(limit),
    "--json",
    LIST_FIELDS,
    ...repoArgs(repo),
  ];
}

export function ghViewArgs(id: string, repo: string | undefined): string[] {
  return ["issue", "view", normalizeIssueId(id), "--json", VIEW_FIELDS, ...repoArgs(repo)];
}

export function ghCreateArgs(input: IssueCreate, repo: string | undefined): string[] {
  // --body is always passed: without it gh drops into an interactive prompt.
  return ["issue", "create", "--title", input.title, "--body", input.body ?? "", ...repoArgs(repo)];
}

export function ghEditArgs(id: string, patch: IssuePatch, repo: string | undefined): string[] {
  if (patch.title === undefined && patch.body === undefined) {
    throw new TrackerError("op:update_issue requires a title or body");
  }
  return [
    "issue",
    "edit",
    normalizeIssueId(id),
    ...(patch.title !== undefined ? ["--title", patch.title] : []),
    ...(patch.body !== undefined ? ["--body", patch.body] : []),
    ...repoArgs(repo),
  ];
}

const CLOSE_STATES: ReadonlySet<string> = new Set(["close", "closed", "done"]);
const OPEN_STATES: ReadonlySet<string> = new Set(["open", "reopen", "reopened"]);

export function ghTransitionArgs(id: string, state: string, repo: string | undefined): string[] {
  const wanted = state.trim().toLowerCase();
  if (CLOSE_STATES.has(wanted)) return ["issue", "close", normalizeIssueId(id), ...repoArgs(repo)];
  if (OPEN_STATES.has(wanted)) return ["issue", "reopen", normalizeIssueId(id), ...repoArgs(repo)];
  throw new TrackerError(`"${state}" is not an issue state here - use open or closed`);
}

export function ghCommentArgs(id: string, body: string, repo: string | undefined): string[] {
  return ["issue", "comment", normalizeIssueId(id), "--body", body, ...repoArgs(repo)];
}

function isMissingBinary(result: RunResult): boolean {
  if (result.code === 127) return true;
  const text = result.stderr.toLowerCase();
  return (
    text.includes("command not found") || text.includes("no such file") || text.includes("enoent")
  );
}

/** One remedy line per failure shape: missing binary, no login, or the raw exit. */
export function describeGhFailure(result: RunResult): string {
  if (isMissingBinary(result)) {
    return "github cli (gh) is not installed - install it, then run: gh auth login";
  }
  const stderr = result.stderr.trim();
  if (stderr.toLowerCase().includes("gh auth login")) {
    return "github cli is not authenticated - run: gh auth login";
  }
  return `gh exited ${result.code}: ${stderr === "" ? "(no stderr)" : stderr}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    return undefined;
  }
}

/** Collect one string field off every element of an array of objects. */
function names(value: unknown, key: string): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const name = asRecord(entry)?.[key];
    if (typeof name === "string" && name !== "") out.push(name);
  }
  return out;
}

/** `#12  [open]  title  label,label  @login` — one issue, one line. */
function issueRow(value: unknown): string | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const number = record["number"];
  const title = record["title"];
  if (typeof number !== "number" || typeof title !== "string") return undefined;
  const state = record["state"];
  const parts = [
    `#${number}`,
    `[${typeof state === "string" ? state.toLowerCase() : "?"}]`,
    clip(title, TITLE_CLIP),
  ];
  const labels = names(record["labels"], "name");
  if (labels.length > 0) parts.push(labels.join(","));
  const assignees = names(record["assignees"], "login");
  if (assignees.length > 0) parts.push(assignees.map((login) => `@${login}`).join(" "));
  return parts.join("  ");
}

function firstLine(text: string): string {
  for (const line of text.split("\n")) {
    if (line.trim() !== "") return line.trim();
  }
  return "";
}

export function renderIssueList(stdout: string): string {
  const parsed = parseJson(stdout);
  if (!Array.isArray(parsed)) return boundText(stdout.trim());
  const rows: string[] = [];
  for (const entry of parsed) {
    const row = issueRow(entry);
    if (row !== undefined) rows.push(row);
  }
  if (rows.length === 0) return "no matching issues";
  return boundText(`${rows.length} issue(s):\n${rows.join("\n")}`);
}

export function renderIssue(stdout: string): string {
  const record = asRecord(parseJson(stdout));
  if (record === undefined) return boundText(stdout.trim());
  const lines: string[] = [];
  const head = issueRow(record);
  if (head !== undefined) lines.push(head);
  const url = record["url"];
  if (typeof url === "string" && url !== "") lines.push(url);
  const body = record["body"];
  if (typeof body === "string" && body.trim() !== "") lines.push("", clip(body.trim(), BODY_CLIP));
  const comments = record["comments"];
  if (Array.isArray(comments) && comments.length > 0) {
    const tail: string[] = [];
    for (const entry of comments.slice(-COMMENT_TAIL)) {
      const comment = asRecord(entry);
      if (comment === undefined) continue;
      const author = asRecord(comment["author"])?.["login"];
      const text = comment["body"];
      if (typeof text !== "string") continue;
      const who = typeof author === "string" && author !== "" ? `@${author}` : "@?";
      tail.push(`${who}: ${clip(firstLine(text), COMMENT_CLIP)}`);
    }
    if (tail.length > 0) {
      lines.push("", `last ${tail.length} of ${comments.length} comment(s):`, ...tail);
    }
  }
  return boundText(lines.join("\n"));
}

async function runGh(
  deps: BackendDeps,
  args: readonly string[],
  signal: AbortSignal | undefined,
): Promise<string> {
  const result = await deps.exec("gh", args, signal);
  if (result.code !== 0) throw new TrackerError(describeGhFailure(result));
  return result.stdout;
}

export const buildGithubBackend: BackendFactory = (deps) => ({
  name: "github",
  async search(query, limit, signal) {
    return renderIssueList(await runGh(deps, ghSearchArgs(query, limit, deps.repo), signal));
  },
  async getIssue(id, signal) {
    return renderIssue(await runGh(deps, ghViewArgs(id, deps.repo), signal));
  },
  async createIssue(input, signal) {
    const out = firstLine(await runGh(deps, ghCreateArgs(input, deps.repo), signal));
    return out === "" ? "issue created" : `issue created - ${out}`;
  },
  async updateIssue(id, patch, signal) {
    await runGh(deps, ghEditArgs(id, patch, deps.repo), signal);
    return `issue #${normalizeIssueId(id)} updated`;
  },
  async transition(id, state, signal) {
    const args = ghTransitionArgs(id, state, deps.repo);
    await runGh(deps, args, signal);
    return `issue #${normalizeIssueId(id)} ${args[1] === "close" ? "closed" : "reopened"}`;
  },
  async comment(id, body, signal) {
    const out = firstLine(await runGh(deps, ghCommentArgs(id, body, deps.repo), signal));
    return out === "" ? "comment added" : `comment added - ${out}`;
  },
});
