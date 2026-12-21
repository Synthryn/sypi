import { pageAddressText, type AddressRequest } from "@synthryn/sypi/sdk/addresses";
import { GitlabError, type Found, type Gitlab } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { FileDiff } from "./models.ts";
import { projectOf, readTool } from "./tools.ts";

const USAGE =
  "Use @gitlab/<group>/<project>/merge_requests[/<n>[/diff[/all|/<i>]]], issues[/<n>] or pipelines[/<id>] (the project may be left out for this checkout's); lists take ?state=opened|closed|merged|all&limit=<n>&author=<username>&label=<name> (merge requests and issues); views take ?comments=0.";
const KINDS = ["merge_requests", "issues", "pipelines"];

const listing = (base: string) =>
  [
    "GitLab addresses (the project may be left out for this checkout's):",
    `${base}/merge_requests[?state=&limit=&author=&label=]  merge requests; /<n>[?comments=0] one merge request`,
    `${base}/merge_requests/<n>/diff  files a merge request changes; /diff/all the whole unified diff; /diff/<i> one file (1-based)`,
    `${base}/issues[?state=&limit=&author=&label=]  issues; /<n>[?comments=0] one issue with its comments`,
    `${base}/pipelines[?status=&limit=]  pipelines; /<id> one pipeline with its jobs`,
  ].join("\n");

interface Reading {
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  notes: string[];
}

interface Named {
  /** The `gitlab_read` arguments the address names. */
  args: Record<string, unknown>;
  /** `diff` plus which file (`all` or a number) for a merge request's diff views. */
  diff?: { which: string | undefined };
}

function named(path: string, query: URLSearchParams): Named {
  const parts = path.split("/").filter((part) => part);
  const at = parts.findIndex((part) => KINDS.includes(part));
  if (at < 0) throw new GitlabError(USAGE);
  const [number, view, which, ...extra] = parts.slice(at + 1);
  const kind = (parts[at] ?? "").slice(0, -1);
  const found: Record<string, unknown> = { kind };
  if (at > 0) found["project"] = parts.slice(0, at).join("/");
  if (
    extra.length > 0 ||
    (view !== undefined && (kind !== "merge_request" || view !== "diff")) ||
    (which !== undefined && view === undefined)
  )
    throw new GitlabError(USAGE);
  if (number !== undefined) {
    found["number"] = Number(number);
    if (view !== undefined) return { args: found, diff: { which } };
  } else {
    const state = query.get(kind === "pipeline" ? "status" : "state");
    if (state !== null) found[kind === "pipeline" ? "status" : "state"] = state;
    for (const key of ["author", "label"]) {
      const value = query.get(key);
      if (value !== null) found[key] = value;
    }
  }
  const limit = query.get("limit");
  if (limit !== null) found["limit"] = Number(limit);
  return { args: found };
}

/** The text of a read result: headline, facts, table, then prose. */
function text(found: Reading): string {
  const lines = [found.summary, ...found.meta.map(({ key, value }) => `${key}: ${value}`)];
  if (found.rows.length > 0)
    lines.push("", found.columns.join(" | "), ...found.rows.map((row) => row.join(" | ")));
  if (found.text !== "") lines.push("", found.text);
  lines.push(...found.notes.map((note) => `Note: ${note}`));
  if (found.truncated) lines.push("(truncated: the host cut the response at its size cap)");
  return lines.join("\n");
}

/** One file as a git-style unified diff. */
const whole = (file: FileDiff): string =>
  [
    `diff --git a/${file.oldPath} b/${file.path}`,
    ...(file.created ? ["new file"] : file.deleted ? ["deleted file"] : []),
    `--- ${file.created ? "/dev/null" : `a/${file.oldPath}`}`,
    `+++ ${file.deleted ? "/dev/null" : `b/${file.path}`}`,
    file.text.trimEnd(),
  ].join("\n");

/** The files of a merge request as one unified diff each, numbered from 1. */
function diffText(
  base: string,
  iid: number,
  found: Found<FileDiff>,
  which: string | undefined,
): string {
  const files = found.items;
  const cut = [
    ...(found.truncated
      ? ["(truncated: the host cut the response at its size cap, so later files may be missing)"]
      : []),
    ...(found.more ? ["(more files exist than the 99 GitLab returns here)"] : []),
  ];
  if (which === "all") return [...cut, ...files.map(whole)].join("\n");
  if (which !== undefined) {
    const at = Number(which);
    const file = files[at - 1];
    if (!Number.isSafeInteger(at) || file === undefined)
      throw new GitlabError(
        `!${iid} changes ${files.length} files; read ${base}/diff/<i> with i from 1 to ${files.length}, or ${base}/diff/all.`,
      );
    return [`${file.path} (${at} of ${files.length})`, ...cut, "", whole(file)].join("\n");
  }
  const sum = (pick: (file: FileDiff) => number) => files.reduce((n, file) => n + pick(file), 0);
  return [
    `${files.length} files changed in !${iid}: +${sum((f) => f.added)} −${sum((f) => f.removed)}`,
    "",
    "# | file | + | −",
    ...files.map((f, i) => `${i + 1} | ${f.path} | ${f.added} | ${f.removed}`),
    ...cut,
    "",
    `Read ${base}/diff/<i> for one file or ${base}/diff/all for the whole diff.`,
  ].join("\n");
}

/** What `@gitlab` offers for completion and container search: the lists of this checkout's project. */
export function listAddress(
  config: Configuration,
  origin: string | undefined,
): { entries: { path: string; detail: string }[] } {
  const project = (origin || config.project).trim();
  return {
    entries:
      project === ""
        ? []
        : [
            { path: `${project}/merge_requests`, detail: "open merge requests" },
            { path: `${project}/issues`, detail: "open issues" },
            { path: `${project}/pipelines`, detail: "recent pipelines" },
          ],
  };
}

/** `@gitlab/...`: merge requests, issues and pipelines through `gitlab_read`'s reads, consent and destination; paged with `?offset=`. */
export async function readAddress(
  request: AddressRequest,
  api: Gitlab,
  config: Configuration,
  origin: string | undefined,
): Promise<string> {
  return pageAddressText(await readWhole(request, api, config, origin), request.query);
}

async function readWhole(
  request: AddressRequest,
  api: Gitlab,
  config: Configuration,
  origin: string | undefined,
): Promise<string> {
  if (request.path.split("/").every((part) => part === ""))
    return listing("@gitlab/<group>/<project>");
  const query = new URLSearchParams(request.query);
  const { args, diff } = named(request.path, query);
  const iid = args["number"] as number | undefined;
  if (diff) {
    if (!Number.isSafeInteger(iid) || (iid as number) < 1) throw new GitlabError(USAGE);
    const project = projectOf(args["project"] as string | undefined, config, origin);
    const found = await api.fileDiffs(project, iid as number);
    return diffText(`@gitlab/${project}/merge_requests/${iid}`, iid as number, found, diff.which);
  }
  const quiet = query.get("comments") === "0" ? { ...config, comments: 0 } : config;
  const { output } = await readTool(args, api, quiet, origin);
  return text(output as unknown as Reading);
}
