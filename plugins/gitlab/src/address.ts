import type { AddressRequest } from "sypi/sdk/addresses";
import { GitlabError, type Gitlab } from "./api.ts";
import type { Configuration } from "./config.ts";
import { readTool } from "./tools.ts";

const USAGE =
  "Use @gitlab/<group>/<project>/merge_requests[/<n>], issues[/<n>] or pipelines[/<id>] (the project may be left out for this checkout's); lists take ?state=opened|closed|merged|all&limit=<n>.";
const KINDS = ["merge_requests", "issues", "pipelines"];
const MAX_TEXT = 262_000;

interface Reading {
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  notes: string[];
}

/** The `gitlab_read` arguments an address names. */
function args(path: string, query: URLSearchParams): Record<string, unknown> {
  const parts = path.split("/").filter((part) => part);
  const at = parts.findIndex((part) => KINDS.includes(part));
  if (at < 0 || parts.length > at + 2) throw new GitlabError(USAGE);
  const kind = (parts[at] ?? "").slice(0, -1);
  const found: Record<string, unknown> = { kind };
  if (at > 0) found["project"] = parts.slice(0, at).join("/");
  const number = parts[at + 1];
  if (number !== undefined) found["number"] = Number(number);
  else {
    const state = query.get(kind === "pipeline" ? "status" : "state");
    if (state !== null) found[kind === "pipeline" ? "status" : "state"] = state;
  }
  const limit = query.get("limit");
  if (limit !== null) found["limit"] = Number(limit);
  return found;
}

/** The text of a read result: headline, facts, table, then prose. */
function text(found: Reading): string {
  const lines = [found.summary, ...found.meta.map(({ key, value }) => `${key}: ${value}`)];
  if (found.rows.length > 0)
    lines.push("", found.columns.join(" | "), ...found.rows.map((row) => row.join(" | ")));
  if (found.text !== "") lines.push("", found.text);
  lines.push(...found.notes.map((note) => `Note: ${note}`));
  if (found.truncated) lines.push("(truncated: the host cut the response at its size cap)");
  return lines.join("\n").slice(0, MAX_TEXT);
}

/** `@gitlab/...`: merge requests, issues and pipelines through `gitlab_read`'s reads, consent and destination. */
export async function readAddress(
  request: AddressRequest,
  api: Gitlab,
  config: Configuration,
  origin: string | undefined,
): Promise<string> {
  const { output } = await readTool(
    args(request.path, new URLSearchParams(request.query)),
    api,
    config,
    origin,
  );
  return text(output as unknown as Reading);
}
