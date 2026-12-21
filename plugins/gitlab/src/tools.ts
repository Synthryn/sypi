import { GitlabError, type Gitlab } from "./api.ts";
import { PROJECT, type Configuration } from "./config.ts";
import { cut, type Item } from "./models.ts";
import { loadItem, loadList, loadPipeline } from "./read.ts";
import type { ItemView, ListView, Opened, PipelineView, What } from "./session.ts";
import { plural, clipLine } from "@synthryn/sypi/sdk/host";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call read, so the panel can show it. */
  readonly opened: Opened;
  readonly project: string;
}

const WHATS: readonly What[] = ["merge_request", "issue", "pipeline"];
export const STATES = ["opened", "closed", "merged", "all"];
const AUTHOR = /^[A-Za-z0-9_.-]{1,255}$/u;
/** The most characters of description and comments one tool result holds. */
const TEXT_CHARS = 12_000;

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new GitlabError(`${key} must be text`);
  return value;
}
function integer(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new GitlabError(`${key} must be a positive whole number`);
  return value as number;
}
/** `!12` for a merge request, `#7` for an issue. */
export const mark = (kind: Item["kind"], iid: number) => `${kind === "issue" ? "#" : "!"}${iid}`;
export const wordOf = (what: What) => (what === "merge_request" ? "merge request" : what);

/** The project a call means: the one it names, else the checkout's origin on this host, else the setting. */
export function projectOf(
  given: string | undefined,
  config: Configuration,
  origin: string | undefined,
): string {
  const project = (given?.trim() || origin || config.project).trim();
  if (project === "")
    throw new GitlabError(
      "No project: name it (group/name), run from a checkout whose origin is on this GitLab, or set the package setting “project”.",
    );
  if (!PROJECT.test(project))
    throw new GitlabError(
      `“${project}” is not a project path such as group/name (or a numeric project id).`,
    );
  return project;
}

/** The kind of thing a call reads, validated. */
export function whatOf(value: string | undefined): What {
  const found = WHATS.find((what) => what === value);
  if (!found) throw new GitlabError("kind is merge_request, issue or pipeline");
  return found;
}

const status = (value: string | undefined, fallback = "–") => value || fallback;

function listOutput(view: ListView, project: string): { [key: string]: Json } {
  const named = view.pipelines.length > 0 || view.what === "pipeline";
  const rows: string[][] = named
    ? view.pipelines.map((p) => [`${p.id}`, status(p.status), p.ref, p.sha, p.created])
    : view.items.map((entry) => [
        mark(entry.kind, entry.iid),
        clipLine(entry.title, 300),
        entry.state,
        entry.author,
        view.what === "merge_request" ? status(entry.pipeline?.status) : entry.labels.join(", "),
        entry.updated,
      ]);
  const count = rows.length;
  return {
    type: `gitlab.${view.what}.list`,
    project,
    summary: clipLine(
      `${plural(count, wordOf(view.what))}${view.filter ? ` (${[view.filter, view.narrow].filter(Boolean).join(", ")})` : ""} in ${project}`,
      500,
    ),
    meta: [],
    columns: named
      ? ["Id", "Status", "Ref", "Commit", "Created"]
      : [
          "Number",
          "Title",
          "State",
          "Author",
          view.what === "merge_request" ? "Pipeline" : "Labels",
          "Updated",
        ],
    rows: rows.slice(0, 50).map((row) => row.map((cell) => clipLine(cell, 400))),
    text: "",
    truncated: view.truncated,
    notes: view.more ? ["More exist; raise limit (up to 30) or narrow the state."] : [],
  };
}

function itemOutput(view: ItemView, project: string): { [key: string]: Json } {
  const { item, files } = view;
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const meta: [string, string][] = [
    ["State", item.draft ? `${item.state} (draft)` : item.state],
    ["Author", item.author],
    ...(item.kind === "merge_request"
      ? ([
          ["Branches", `${item.source} → ${item.target}`],
          ["Files changed", item.files],
          ["Lines", `+${added} −${removed}${view.filesPartial ? " (partial)" : ""}`],
          ["Pipeline", item.pipeline ? `#${item.pipeline.id} ${item.pipeline.status}` : "none"],
          ["Conflicts", item.conflicts ? "yes" : "no"],
        ] as [string, string][])
      : []),
    ["Labels", item.labels.join(", ")],
    ["Updated", item.updated],
    ["Link", item.url],
  ];
  const comments = view.notes.map((entry) => `— ${entry.author} ${entry.when}: ${entry.body}`);
  const body = [
    item.description.trim() || "(no description)",
    ...(comments.length > 0
      ? ["", `Comments (latest ${comments.length} of ${item.comments}):`, ...comments]
      : []),
  ];
  const notes: string[] = [];
  if (view.filesPartial)
    notes.push(
      "Line counts come from the first files only (more files, or the host cut the diff).",
    );
  if (view.truncated)
    notes.push("The host cut a response at its size cap; some fields may be missing.");
  return {
    type: `gitlab.${item.kind}`,
    project,
    summary: clipLine(`${mark(item.kind, item.iid)} ${item.title} (${item.state})`, 500),
    meta: meta
      .filter(([, value]) => value !== "")
      .slice(0, 24)
      .map(([key, value]) => ({ key, value: clipLine(value, 400) })),
    columns: item.kind === "merge_request" ? ["File", "Added", "Removed"] : [],
    rows: files
      .slice(0, 50)
      .map((file) => [clipLine(file.path, 400), `${file.added}`, `${file.removed}`]),
    text: cut(body.join("\n"), TEXT_CHARS),
    truncated: view.truncated || view.filesPartial,
    notes: notes.map((note) => clipLine(note, 300)),
  };
}

function pipelineOutput(view: PipelineView, project: string): { [key: string]: Json } {
  const { pipeline } = view;
  const failed = view.jobs.filter((entry) => entry.status === "failed").length;
  return {
    type: "gitlab.pipeline",
    project,
    summary: clipLine(
      `Pipeline ${pipeline.id} ${pipeline.status} on ${pipeline.ref}: ${plural(view.jobs.length, "job")}, ${failed} failed`,
      500,
    ),
    meta: [
      ["Status", pipeline.status],
      ["Ref", pipeline.ref],
      ["Commit", pipeline.sha],
      ["Started by", view.by],
      ["Duration", view.duration > 0 ? `${view.duration} s` : ""],
      ["Link", pipeline.url],
    ]
      .filter(([, value]) => value !== "")
      .map(([key, value]) => ({ key: key ?? "", value: clipLine(value ?? "", 400) })),
    columns: ["Job", "Name", "Stage", "Status"],
    rows: view.jobs
      .slice(0, 50)
      .map((entry) =>
        [
          `${entry.id}`,
          entry.name,
          entry.stage,
          entry.optional && entry.status === "failed" ? "failed (allowed)" : entry.status,
        ].map((cell) => clipLine(cell, 400)),
      ),
    text: "",
    truncated: view.truncated || view.more,
    notes: view.more ? ["More jobs exist than are listed."] : [],
  };
}

/** gitlab_read: a list when no number is given, else one merge request, issue or pipeline. */
export async function readTool(
  args: Args,
  api: Gitlab,
  config: Configuration,
  origin: string | undefined,
): Promise<ToolResult> {
  const what = whatOf(str(args, "kind"));
  const project = projectOf(str(args, "project"), config, origin);
  const number = integer(args, "number");
  const limit = integer(args, "limit") ?? config.limit;
  if (limit > 30) throw new GitlabError("limit is at most 30");
  if (number === undefined) {
    const state = str(args, "state");
    if (state !== undefined && !STATES.includes(state))
      throw new GitlabError(`state is one of ${STATES.join(", ")}`);
    if (state === "merged" && what === "issue")
      throw new GitlabError("Only merge requests are merged.");
    const filter = what === "pipeline" ? (str(args, "status") ?? "") : (state ?? "");
    const author = str(args, "author");
    const label = str(args, "label");
    if (what === "pipeline" && (author !== undefined || label !== undefined))
      throw new GitlabError("author and label narrow merge requests and issues, not pipelines.");
    if (author !== undefined && !AUTHOR.test(author))
      throw new GitlabError("author is one GitLab username (letters, digits, _ . -).");
    const opened = await loadList(api, project, what, filter, limit, { author, label });
    return { output: listOutput(opened, project), opened, project };
  }
  if (what === "pipeline") {
    const opened = await loadPipeline(api, project, number);
    return { output: pipelineOutput(opened, project), opened, project };
  }
  const opened = await loadItem(api, config, project, what, number);
  return { output: itemOutput(opened, project), opened, project };
}
