import type { AddressRequest } from "sypi/sdk/addresses";
import { GithubError } from "./http.ts";
import type { ToolContext } from "./args.ts";
import type { Reading } from "./render.ts";
import { readTool } from "./tools.ts";

const USAGE =
  "Use @github/<owner>/<repo>/issues[/<n>] or @github/<owner>/<repo>/pulls[/<n>[/diff]]; lists take ?state=open|closed|all&limit=<n>.";
const MAX_TEXT = 262_000;

/** The read tool and arguments an address names. */
function route(path: string, query: URLSearchParams): [string, Record<string, unknown>] {
  const [owner, name, kind, number, view, ...extra] = path.split("/").filter((part) => part);
  const issues = kind === "issues";
  const n = number === undefined ? undefined : Number(number);
  if (
    !owner ||
    !name ||
    !(issues || kind === "pulls") ||
    extra.length > 0 ||
    (n !== undefined && !Number.isSafeInteger(n)) ||
    (view !== undefined && (issues || view !== "diff"))
  )
    throw new GithubError(USAGE);
  const args: Record<string, unknown> = { repository: `${owner}/${name}` };
  if (n !== undefined) {
    args["number"] = n;
    return [issues ? "github.issue.view" : view ? "github.pr.diff" : "github.pr.view", args];
  }
  const state = query.get("state");
  if (state !== null) args["state"] = state;
  const limit = query.get("limit");
  if (limit !== null) args["limit"] = Number(limit);
  return [issues ? "github.issue.list" : "github.pr.list", args];
}

/** The text of a read tool's result: headline, facts, table, then prose or diff. */
export function readingText(found: Reading): string {
  const lines = [found.summary, ...found.meta.map(({ key, value }) => `${key}: ${value}`)];
  if (found.rows.length > 0)
    lines.push("", found.columns.join(" | "), ...found.rows.map((row) => row.join(" | ")));
  if (found.text !== "") lines.push("", found.text);
  lines.push(...found.notes.map((note) => `Note: ${note}`));
  if (found.truncated) lines.push("(truncated: the host cut the response at its size cap)");
  return lines.join("\n").slice(0, MAX_TEXT);
}

/** `@github/...`: issues and pull requests through the same reads, consent and destinations as the tools. */
export async function readAddress(request: AddressRequest, ctx: ToolContext): Promise<string> {
  const [tool, args] = route(request.path, new URLSearchParams(request.query));
  return readingText((await readTool(tool, args, ctx)).output as Reading);
}
