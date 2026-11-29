import { BitbucketError, type Bitbucket } from "./api.ts";
import { REPO, WORKSPACE, type Configuration } from "./config.ts";
import { clip, cut, type Status } from "./models.ts";
import { loadList, loadPipeline, loadPull, type Target } from "./read.ts";
import type { ListView, Opened, PipelineView, PullView, What } from "./session.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call read, so the panel can show it. */
  readonly opened: Opened;
  readonly target: Target;
}

export const WHATS: readonly What[] = ["repository", "pull_request", "pipeline"];
export const STATES = ["open", "merged", "declined"];
/** The most characters of description, builds and comments one tool result holds. */
const TEXT_CHARS = 12_000;
/** A path Bitbucket gave as a `next` link: below the API root, no dot segment, no escape of an escape. */
const NEXT = /^\/repositories\/[\w.\-/~%?=&,+:{}]{1,900}$/u;

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new BitbucketError(`${key} must be text`);
  return value;
}
export function integer(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new BitbucketError(`${key} must be a positive whole number`);
  return value as number;
}
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
export const wordOf = (what: What) => (what === "pull_request" ? "pull request" : what);

/** The repository and workspace a call means: the ones it names, else the checkout's origin, else the settings. */
export function targetOf(
  given: { repo?: string | undefined; workspace?: string | undefined },
  config: Configuration,
  origin: string | undefined,
  needRepo: boolean,
): Target {
  const repo = (given.repo?.trim() || origin || config.repo).trim();
  if (repo !== "" && !REPO.test(repo))
    throw new BitbucketError(`“${repo}” is not a repository such as workspace/repo.`);
  const workspace = (given.workspace?.trim() || repo.split("/")[0] || config.workspace).trim();
  if (workspace !== "" && !WORKSPACE.test(workspace))
    throw new BitbucketError(`“${workspace}” is not a workspace slug.`);
  if (needRepo && repo === "")
    throw new BitbucketError(
      "No repository: name it (workspace/repo), run from a checkout whose origin is on this Bitbucket, or set the package setting “repo”.",
    );
  if (!needRepo && workspace === "")
    throw new BitbucketError(
      "No workspace: name it, name a repository (workspace/repo), or set the package setting “workspace”.",
    );
  return { repo, workspace };
}

/** The kind of thing a call reads, validated. */
export function whatOf(value: string | undefined): What {
  const found = WHATS.find((what) => what === value);
  if (!found) throw new BitbucketError("kind is repository, pull_request or pipeline");
  return found;
}

const word = (value: string | undefined, fallback = "–") => value || fallback;
const MARK: Readonly<Record<Status, string>> = {
  success: "✓",
  failed: "✗",
  running: "…",
  pending: "…",
  stopped: "–",
  "": "·",
};
export const glyph = (value: Status) => MARK[value];

function listOutput(view: ListView, target: Target): { [key: string]: Json } {
  const name = target.repo || target.workspace;
  let columns: string[];
  let rows: string[][];
  if (view.what === "repository") {
    columns = ["Repository", "Access", "Language", "Branch", "Updated"];
    rows = view.repos.map((entry) => [
      entry.name,
      entry.private ? "private" : "public",
      entry.language,
      entry.branch,
      entry.updated,
    ]);
  } else if (view.what === "pipeline") {
    columns = ["Number", "Status", "Ref", "Commit", "Created"];
    rows = view.pipelines.map((entry) => [
      `${entry.id}`,
      word(entry.status),
      entry.ref,
      entry.commit.slice(0, 8),
      entry.created,
    ]);
  } else {
    columns = ["Number", "Title", "State", "Author", "Reviewers", "Build", "Updated"];
    rows = view.pulls.map((entry) => [
      `#${entry.id}`,
      clip(entry.title, 300),
      entry.state,
      entry.author,
      entry.reviewers
        .map((who) => `${who.name}${who.approved ? " ✓" : who.changes ? " ±" : ""}`)
        .join(", "),
      word(entry.build),
      entry.updated,
    ]);
  }
  return {
    type: `bitbucket.${view.what}.list`,
    repo: target.repo,
    summary: clip(
      `${plural(rows.length, wordOf(view.what))}${view.filter ? ` (${view.filter})` : ""} in ${name}`,
      500,
    ),
    meta: [],
    columns,
    rows: rows.slice(0, 50).map((row) => row.map((cell) => clip(cell, 400))),
    text: "",
    truncated: view.truncated,
    next: view.next,
    notes: view.next
      ? [
          "More exist: pass `next` from this result (with the same kind and repo) for the next page.",
        ]
      : [],
  };
}

function pullOutput(view: PullView, target: Target): { [key: string]: Json } {
  const { pull, files } = view;
  const added = files.reduce((sum, entry) => sum + entry.added, 0);
  const removed = files.reduce((sum, entry) => sum + entry.removed, 0);
  const partial = view.filesTotal > files.length;
  const reviewers = pull.reviewers.map(
    (who) =>
      `${who.name}${who.approved ? " (approved)" : who.changes ? " (changes requested)" : ""}`,
  );
  const meta: [string, string][] = [
    ["State", pull.draft ? `${pull.state} (draft)` : pull.state],
    ["Author", pull.author],
    ["Branches", `${pull.source} → ${pull.destination}`],
    ["Reviewers", reviewers.join(", ")],
    ["Approvals", `${pull.approvals} of ${plural(pull.reviewers.length, "reviewer")}`],
    ["Build", word(pull.build, "none reported")],
    ["Files changed", files.length > 0 ? `${view.filesTotal || files.length}` : ""],
    ["Lines", files.length > 0 ? `+${added} −${removed}${partial ? " (partial)" : ""}` : ""],
    ["Comments", `${pull.comments}`],
    ["Tasks", pull.tasks > 0 ? `${pull.tasks} open` : ""],
    ["Updated", pull.updated],
    ["Link", pull.url],
  ];
  const builds = view.builds.map((entry) => `— ${entry.name}: ${word(entry.status)}`);
  const comments = view.comments.map((entry) => `— ${entry.author} ${entry.when}: ${entry.body}`);
  const body = [
    pull.description.trim() || "(no description)",
    ...(builds.length > 0 ? ["", "Builds:", ...builds] : []),
    ...(comments.length > 0
      ? ["", `Comments (latest ${comments.length} of ${pull.comments}):`, ...comments]
      : []),
  ];
  const notes: string[] = [];
  if (partial)
    notes.push("Line counts come from the first files only; Bitbucket lists more files.");
  if (view.truncated)
    notes.push("The host cut a response at its size cap; some fields may be missing.");
  return {
    type: "bitbucket.pull_request",
    repo: target.repo,
    summary: clip(`#${pull.id} ${pull.title} (${pull.state})`, 500),
    meta: meta
      .filter(([, value]) => value !== "")
      .slice(0, 24)
      .map(([key, value]) => ({ key, value: clip(value, 400) })),
    columns: ["File", "Status", "Added", "Removed"],
    rows: files
      .slice(0, 50)
      .map((entry) => [clip(entry.path, 400), entry.kind, `${entry.added}`, `${entry.removed}`]),
    text: cut(body.join("\n"), TEXT_CHARS),
    truncated: view.truncated || partial,
    next: "",
    notes: notes.map((note) => clip(note, 300)),
  };
}

function pipelineOutput(view: PipelineView, target: Target): { [key: string]: Json } {
  const { pipeline } = view;
  const failed = view.steps.filter((entry) => entry.status === "failed").length;
  return {
    type: "bitbucket.pipeline",
    repo: target.repo,
    summary: clip(
      `Pipeline ${pipeline.id} ${word(pipeline.status)} on ${pipeline.ref}: ${plural(view.steps.length, "step")}, ${failed} failed`,
      500,
    ),
    meta: [
      ["Status", pipeline.status],
      ["Ref", pipeline.ref],
      ["Commit", pipeline.commit.slice(0, 8)],
      ["Started by", pipeline.by],
      ["Duration", pipeline.duration > 0 ? `${pipeline.duration} s` : ""],
      ["Created", pipeline.created],
    ]
      .filter(([, value]) => value !== "")
      .map(([key, value]) => ({ key: key ?? "", value: clip(value ?? "", 400) })),
    columns: ["Step", "Status", "Duration"],
    rows: view.steps
      .slice(0, 50)
      .map((entry) =>
        [entry.name, word(entry.status), entry.duration > 0 ? `${entry.duration} s` : ""].map(
          (cell) => clip(cell, 400),
        ),
      ),
    text: "",
    truncated: view.truncated || view.more,
    next: "",
    notes: view.more ? ["More steps exist than are listed."] : [],
  };
}

/** bitbucket_read: a list when no number is given, else one pull request or pipeline. */
export async function readTool(
  args: Args,
  api: Bitbucket,
  config: Configuration,
  origin: string | undefined,
): Promise<ToolResult> {
  const what = whatOf(str(args, "kind"));
  const target = targetOf(
    { repo: str(args, "repo"), workspace: str(args, "workspace") },
    config,
    origin,
    what !== "repository",
  );
  const number = integer(args, "number");
  const limit = integer(args, "limit") ?? config.limit;
  if (limit > 30) throw new BitbucketError("limit is at most 30");
  if (number === undefined) {
    const state = str(args, "state");
    if (state !== undefined && !STATES.includes(state))
      throw new BitbucketError(`state is one of ${STATES.join(", ")}`);
    const next = str(args, "next") ?? "";
    if (next !== "" && (!NEXT.test(next) || /\.\.|%25|%5c/iu.test(next)))
      throw new BitbucketError("next is a path from an earlier result's `next`");
    const opened = await loadList(
      api,
      target,
      what,
      what === "pull_request" ? (state ?? "") : "",
      limit,
      next,
    );
    return { output: listOutput(opened, target), opened, target };
  }
  if (what === "repository")
    throw new BitbucketError("A repository is read as a list, not by number.");
  if (what === "pipeline") {
    const opened = await loadPipeline(api, target.repo, number);
    return { output: pipelineOutput(opened, target), opened, target };
  }
  const opened = await loadPull(api, config, target.repo, number);
  return { output: pullOutput(opened, target), opened, target };
}
