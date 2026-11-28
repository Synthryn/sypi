import { git, GitError, relativePath, revision } from "../../git/src/git.ts";
import type { Configuration } from "./config.ts";

export interface Ref {
  readonly name: string;
  readonly kind: "branch" | "remote" | "tag" | "head";
  /** The branch HEAD is on, or HEAD itself when detached. */
  readonly current: boolean;
}

export interface Commit {
  readonly hash: string;
  readonly parents: readonly string[];
  readonly author: string;
  readonly email: string;
  /** Seconds since the epoch. */
  readonly at: number;
  readonly refs: readonly Ref[];
  readonly subject: string;
  /** The message after the subject; only a commit read for its detail has one. */
  readonly body: string;
}

/** What the person asked to see; an empty `range` means the settings' scope. */
export interface Query {
  readonly range: string;
  readonly author: string;
  readonly path: string;
  readonly skip: number;
  readonly limit: number;
}

const LIST = "--format=%x01%H%x00%P%x00%an%x00%ae%x00%at%x00%D%x00%s";
const WITH_BODY = `${LIST}%x00%b`;
const MAX_BYTES = 600_000;

function refsOf(decorations: string): Ref[] {
  const out: Ref[] = [];
  for (const part of decorations.split(", ")) {
    if (part === "") continue;
    if (part === "HEAD") out.push({ name: "HEAD", kind: "head", current: true });
    else if (part.startsWith("HEAD -> refs/heads/"))
      out.push({ name: part.slice(19), kind: "branch", current: true });
    else if (part.startsWith("tag: refs/tags/"))
      out.push({ name: part.slice(15), kind: "tag", current: false });
    else if (part.startsWith("refs/heads/"))
      out.push({ name: part.slice(11), kind: "branch", current: false });
    else if (part.startsWith("refs/remotes/"))
      out.push({ name: part.slice(13), kind: "remote", current: false });
  }
  return out;
}

/** The records `git log` printed in the format above, newest first. */
export function parseLog(output: string): Commit[] {
  const commits: Commit[] = [];
  for (const record of output.split("\x01")) {
    const fields = record.split("\0");
    if (fields.length < 7) continue;
    const [hash = "", parents = "", author = "", email = "", at = "0", refs = "", subject = ""] =
      fields;
    commits.push({
      hash,
      parents: parents === "" ? [] : parents.split(" "),
      author,
      email,
      at: Number.parseInt(at, 10) || 0,
      refs: refsOf(refs),
      subject: subject.replace(/\n+$/u, ""),
      body: fields.slice(7).join("\0").trim(),
    });
  }
  return commits;
}

const NO_COMMITS =
  /does not have any commits yet|unknown revision|bad default revision|bad revision 'HEAD'/u;

/** The commits a query selects and whether more follow; an empty repository has none. */
export async function readLog(
  cwd: string,
  query: Query,
  scope: Configuration["scope"],
): Promise<{ commits: Commit[]; more: boolean }> {
  const range = query.range === "" || query.range === "all" ? "" : revision(query.range, "range");
  if (query.author.length > 128 || query.author.includes("\0"))
    throw new GitError("Invalid author: at most 128 characters");
  const path = query.path === "" ? undefined : relativePath(query.path);
  const args = [
    "log",
    "--date-order",
    "--decorate=full",
    "--no-color",
    LIST,
    `--max-count=${query.limit + 1}`,
    ...(query.skip > 0 ? [`--skip=${query.skip}`] : []),
    ...(query.author === ""
      ? []
      : ["--fixed-strings", "--regexp-ignore-case", `--author=${query.author}`]),
    // Rewriting parents keeps the lanes connected when a path hides commits between.
    ...(path === undefined ? [] : ["--parents"]),
    ...(range !== "" ? [range] : scope === "head" ? ["HEAD"] : ["--exclude=refs/stash", "--all"]),
    "--",
    ...(path === undefined ? [] : [path]),
  ];
  let output: string;
  try {
    output = (await git(cwd, args, { maxBytes: MAX_BYTES })).stdout;
  } catch (error) {
    if (error instanceof GitError && NO_COMMITS.test(error.message) && range === "")
      return { commits: [], more: false };
    throw error;
  }
  const all = parseLog(output);
  return { commits: all.slice(0, query.limit), more: all.length > query.limit };
}

/** One commit with its message body. */
export async function readCommit(cwd: string, hash: string): Promise<Commit> {
  const { stdout } = await git(cwd, [
    "log",
    "-1",
    "--no-walk",
    "--decorate=full",
    "--no-color",
    WITH_BODY,
    revision(hash, "commit"),
    "--",
  ]);
  const commit = parseLog(stdout)[0];
  if (!commit) throw new GitError(`No commit ${hash}`);
  return commit;
}

export interface Branch {
  readonly name: string;
  readonly current: boolean;
}

/** Local branches, most recently committed first. */
export async function readBranches(cwd: string, limit: number): Promise<Branch[]> {
  if (limit === 0) return [];
  const { stdout } = await git(cwd, [
    "for-each-ref",
    "--sort=-committerdate",
    `--count=${limit}`,
    "--format=%(HEAD)%(refname:short)",
    "refs/heads",
  ]);
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => ({ name: line.slice(1), current: line.startsWith("*") }));
}

const UNITS: readonly [number, string][] = [
  [60, "m"],
  [3600, "h"],
  [86_400, "d"],
  [604_800, "w"],
  [2_592_000, "mo"],
  [31_536_000, "y"],
];

/** `3d ago`, or `YYYY-MM-DD` for the date style. */
export function age(at: number, nowSeconds: number, style: Configuration["timeStyle"]): string {
  if (style === "date") return new Date(at * 1000).toISOString().slice(0, 10);
  const seconds = Math.max(0, nowSeconds - at);
  if (seconds < 60) return "just now";
  let shown = "";
  for (const [size, unit] of UNITS)
    if (seconds >= size) shown = `${Math.floor(seconds / size)}${unit}`;
  return `${shown} ago`;
}
