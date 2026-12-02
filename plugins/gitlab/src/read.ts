import type { Gitlab } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { ItemView, ListView, PipelineView, What } from "./session.ts";

/** Files whose line counts a merge request card sums; a bigger change is reported as partial. */
const FILES = 30;
/** Jobs one pipeline card lists. */
const JOBS = 30;

/** A list of merge requests, issues or pipelines, newest first. */
export async function loadList(
  api: Gitlab,
  project: string,
  what: What,
  filter: string,
  limit: number,
  narrow: { author?: string | undefined; label?: string | undefined } = {},
): Promise<ListView> {
  if (what === "pipeline") {
    const found = await api.pipelines(project, filter, limit);
    return {
      kind: "list",
      what,
      filter,
      narrow: "",
      items: [],
      pipelines: found.items,
      more: found.more,
      truncated: found.truncated,
    };
  }
  const found = await api.items(project, what, filter || "opened", limit, narrow);
  return {
    kind: "list",
    what,
    filter: filter || "opened",
    narrow: [
      ...(narrow.author === undefined ? [] : [`author ${narrow.author}`]),
      ...(narrow.label === undefined ? [] : [`label ${narrow.label}`]),
    ].join(", "),
    items: found.items,
    pipelines: [],
    more: found.more,
    truncated: found.truncated,
  };
}

/** One merge request or issue with its latest comments (and, for a merge request, the files it changes). */
export async function loadItem(
  api: Gitlab,
  config: Configuration,
  project: string,
  what: "merge_request" | "issue",
  iid: number,
): Promise<ItemView> {
  const [shown, notes, files] = await Promise.all([
    api.item(project, what, iid),
    config.comments > 0
      ? api.notes(project, what, iid, config.comments)
      : { items: [], truncated: false },
    what === "merge_request" ? api.diffs(project, iid, FILES) : undefined,
  ]);
  return {
    kind: "item",
    item: shown.found,
    files: files?.items ?? [],
    filesPartial: files ? files.more || files.truncated : false,
    notes: notes.items,
    truncated: shown.truncated || notes.truncated,
  };
}

/** One pipeline with its jobs. */
export async function loadPipeline(
  api: Gitlab,
  project: string,
  id: number,
): Promise<PipelineView> {
  const [shown, jobs] = await Promise.all([api.pipeline(project, id), api.jobs(project, id, JOBS)]);
  return {
    kind: "pipeline",
    pipeline: shown.found,
    duration: shown.duration,
    by: shown.by,
    jobs: jobs.items,
    more: jobs.more,
    truncated: jobs.truncated,
  };
}
