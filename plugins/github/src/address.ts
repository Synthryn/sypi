import { pageAddressText, type AddressRequest } from "@synthryn/sypi/sdk/addresses";
import { GithubError } from "./http.ts";
import { repositoryOf, type ToolContext } from "./args.ts";
import type { Reading } from "./render.ts";
import { readTool } from "./tools.ts";

const USAGE =
  "Use @github/<owner>/<repo>/issues[/<n>] or @github/<owner>/<repo>/pulls[/<n>[/diff[/all|/<i>]]]; lists take ?state=open|closed|all&limit=<n>&author=<user>&label=<name>; views take ?comments=0.";

const views = (base: string) =>
  [
    `${base}/issues[?state=&limit=&author=&label=]  issues; /<n>[?comments=0] one issue with its comments`,
    `${base}/pulls[?state=&limit=&author=&label=]  pull requests; /<n>[?comments=0] one pull request`,
    `${base}/pulls/<n>/diff  files a pull request changes; /diff/all the whole unified diff; /diff/<i> one file (1-based)`,
  ].join("\n");

/** `@github` and `@github/<owner>/<repo>`: what can be read, without a request. */
function listing(repository: string | undefined): string {
  const base = repository === undefined ? "@github/<owner>/<repo>" : `@github/${repository}`;
  return [
    repository === undefined
      ? "GitHub addresses (name the repository; it was not inferred from this checkout):"
      : `GitHub addresses for ${repository}:`,
    views(base),
    repository === undefined
      ? ""
      : "The owner and repository may be left out for this checkout's repository: @github/pulls/<n>.",
  ]
    .filter((line) => line)
    .join("\n");
}

interface DiffFile {
  readonly path: string;
  readonly text: string;
  readonly added: number;
  readonly removed: number;
}
/** A unified diff cut at its `diff --git` headers, with the lines each file adds and removes. */
function diffFiles(diff: string): DiffFile[] {
  return diff
    .split(/^(?=diff --git )/mu)
    .filter((block) => block.startsWith("diff --git "))
    .map((text) => {
      const path = /^diff --git a\/.* b\/(.*)$/mu.exec(text)?.[1] ?? "";
      let added = 0;
      let removed = 0;
      let inHunk = false;
      for (const line of text.split("\n")) {
        if (line.startsWith("@@")) inHunk = true;
        else if (!inHunk) continue;
        else if (line.startsWith("+")) added++;
        else if (line.startsWith("-")) removed++;
      }
      return { path, text, added, removed };
    });
}

function diffText(
  repository: string,
  number: number,
  diff: { diff: string; truncated: boolean },
  which: string | undefined,
): string {
  const files = diffFiles(diff.diff);
  const base = `@github/${repository}/pulls/${number}/diff`;
  const cut = diff.truncated
    ? ["(truncated: the host cut the diff at its size cap, so later files may be missing)"]
    : [];
  if (which === "all") return [...cut, diff.diff].join("\n");
  if (which !== undefined) {
    const at = Number(which);
    const file = files[at - 1];
    if (!Number.isSafeInteger(at) || file === undefined)
      throw new GithubError(
        `#${number} changes ${files.length} files; read ${base}/<i> with i from 1 to ${files.length}, or ${base}/all.`,
      );
    return [`${file.path} (${at} of ${files.length})`, ...cut, "", file.text].join("\n");
  }
  return [
    `${files.length} files changed in #${number}: +${files.reduce((sum, f) => sum + f.added, 0)} −${files.reduce((sum, f) => sum + f.removed, 0)}`,
    "",
    "# | file | + | −",
    ...files.map((f, i) => `${i + 1} | ${f.path} | ${f.added} | ${f.removed}`),
    ...cut,
    "",
    `Read ${base}/<i> for one file or ${base}/all for the whole diff.`,
  ].join("\n");
}

/** The text of a read tool's result: headline, facts, table, then prose or diff. */
export function readingText(found: Reading): string {
  const lines = [found.summary, ...found.meta.map(({ key, value }) => `${key}: ${value}`)];
  if (found.rows.length > 0)
    lines.push("", found.columns.join(" | "), ...found.rows.map((row) => row.join(" | ")));
  if (found.text !== "") lines.push("", found.text);
  lines.push(...found.notes.map((note) => `Note: ${note}`));
  if (found.truncated) lines.push("(truncated: the host cut the response at its size cap)");
  return lines.join("\n");
}

/** What `@github` offers for completion and container search: the lists of this checkout's repository. */
export function listAddress(ctx: ToolContext): { entries: { path: string; detail: string }[] } {
  const repository = ctx.fallback;
  return {
    entries:
      repository === undefined
        ? []
        : [
            { path: `${repository}/issues`, detail: "open issues" },
            { path: `${repository}/pulls`, detail: "open pull requests" },
          ],
  };
}

/** `@github/...`: issues and pull requests through the same reads, consent and destinations as the tools; paged with `?offset=`. */
export async function readAddress(request: AddressRequest, ctx: ToolContext): Promise<string> {
  return pageAddressText(await readWhole(request, ctx), request.query);
}

async function readWhole(request: AddressRequest, ctx: ToolContext): Promise<string> {
  const query = new URLSearchParams(request.query);
  const parts = request.path.split("/").filter((part) => part);
  if (parts.length === 0) return listing(ctx.fallback);
  // `@github/pulls/7` leaves the repository out; anything else names owner and name first.
  const inferred =
    (parts[0] === "issues" || parts[0] === "pulls") &&
    (parts[1] === undefined || /^\d+$/u.test(parts[1]));
  const [owner, name] = inferred ? [] : parts;
  if (!inferred && !name) throw new GithubError(USAGE);
  const repository = repositoryOf(inferred ? {} : { repository: `${owner}/${name}` }, ctx.fallback);
  const rest = parts.slice(inferred ? 0 : 2);
  if (rest.length === 0) return listing(repository);
  const [kind, number, view, which, ...extra] = rest;
  const issues = kind === "issues";
  const n = number === undefined ? undefined : Number(number);
  if (
    !(issues || kind === "pulls") ||
    extra.length > 0 ||
    (n !== undefined && (!Number.isSafeInteger(n) || n < 1)) ||
    (view !== undefined && (issues || n === undefined || view !== "diff")) ||
    (which !== undefined && view === undefined)
  )
    throw new GithubError(USAGE);
  const args: Record<string, unknown> = { repository };
  if (n === undefined) {
    for (const key of ["state", "author", "label"]) {
      const value = query.get(key);
      if (value !== null) args[key] = value;
    }
    const limit = query.get("limit");
    if (limit !== null) args["limit"] = Number(limit);
    return readingText(
      (await readTool(issues ? "github.issue.list" : "github.pr.list", args, ctx))
        .output as Reading,
    );
  }
  if (view !== undefined) return diffText(repository, n, await ctx.api.diff(repository, n), which);
  args["number"] = n;
  const quiet = query.get("comments") === "0";
  if (issues && quiet) args["comments"] = 0;
  const tool = issues ? "github.issue.view" : "github.pr.view";
  const used = quiet && !issues ? { ...ctx, panelComments: 0 } : ctx;
  return readingText((await readTool(tool, args, used)).output as Reading);
}
