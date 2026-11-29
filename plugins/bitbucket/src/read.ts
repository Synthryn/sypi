import type { Bitbucket } from "./api.ts";
import type { Configuration } from "./config.ts";
import { combined, type Pipeline, type Pull } from "./models.ts";
import type { ListView, PipelineView, PullView, What } from "./session.ts";

/** Files whose line counts a pull request card lists; Bitbucket's own total says when there are more. */
const FILES = 30;
/** Steps one pipeline card lists. */
const STEPS = 30;
/** Pull requests of a list whose builds are looked up (one request each), newest first. */
const BUILDS = 8;

/** Where a list reads: the repository for pull requests and pipelines, the workspace for repositories. */
export interface Target {
  readonly repo: string;
  readonly workspace: string;
}

/** Each of the first pull requests with the state of its builds; a lookup that fails leaves it unknown. */
async function withBuilds(api: Bitbucket, repo: string, pulls: readonly Pull[]): Promise<Pull[]> {
  return Promise.all(
    pulls.map(async (entry, at) =>
      at < BUILDS
        ? {
            ...entry,
            build: combined((await api.builds(repo, entry.id).catch(() => undefined))?.items ?? []),
          }
        : entry,
    ),
  );
}

/** A list of repositories, pull requests or pipelines, newest first; `next` asks for a later page. */
export async function loadList(
  api: Bitbucket,
  at: Target,
  what: What,
  filter: string,
  limit: number,
  next = "",
): Promise<ListView> {
  const none = { repos: [], pulls: [], pipelines: [], filter: "" };
  if (what === "repository") {
    const found = await api.repos(at.workspace, limit, next);
    return {
      kind: "list",
      what,
      ...none,
      repos: found.items,
      next: found.next,
      truncated: found.truncated,
    };
  }
  if (what === "pipeline") {
    const found = await api.pipelines(at.repo, limit, next);
    return {
      kind: "list",
      what,
      ...none,
      pipelines: found.items,
      next: found.next,
      truncated: found.truncated,
    };
  }
  const state = filter || "open";
  const found = await api.pulls(at.repo, state, limit, next);
  return {
    kind: "list",
    what,
    ...none,
    filter: state,
    pulls: await withBuilds(api, at.repo, found.items),
    next: found.next,
    truncated: found.truncated,
  };
}

/** One pull request with its builds, its latest comments and the files it changes. */
export async function loadPull(
  api: Bitbucket,
  config: Configuration,
  repo: string,
  id: number,
): Promise<PullView> {
  const [shown, comments, files, builds] = await Promise.all([
    api.pull(repo, id),
    config.comments > 0 ? api.comments(repo, id, config.comments) : { items: [], truncated: false },
    api.files(repo, id, FILES),
    api.builds(repo, id).catch(() => undefined),
  ]);
  return {
    kind: "pull",
    pull: { ...shown.found, build: combined(builds?.items ?? []) },
    files: files.items,
    filesTotal: files.size,
    builds: builds?.items ?? [],
    comments: comments.items,
    truncated: shown.truncated || comments.truncated || files.truncated,
  };
}

/** One pipeline with its steps; a number is the one the repository shows. */
export async function loadPipeline(
  api: Bitbucket,
  repo: string,
  which: Pipeline | number,
): Promise<PipelineView> {
  const shown = typeof which === "number" ? await api.pipelineNumbered(repo, which) : which;
  const steps = await api.steps(repo, shown.uuid, STEPS);
  return {
    kind: "pipeline",
    pipeline: shown,
    steps: steps.items,
    more: steps.next !== "",
    truncated: steps.truncated,
  };
}
