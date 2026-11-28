import type { Repository } from "./api.ts";
import type { ToolContext } from "./args.ts";
import {
  issueCard,
  issueList,
  pullCard,
  pullList,
  runCard,
  runList,
  tabs,
  type ListKind,
  type Look,
} from "./cards.ts";
import {
  loadIssue,
  loadPull,
  loadRun,
  type IssueData,
  type PullData,
  type RunData,
} from "./load.ts";
import type { Issue, Pull, Run } from "./models.ts";
import type { Node } from "./nodes.ts";

/** What a session's panel shows. Each variant holds what it was loaded with, so drawing needs no network. */
export type Screen =
  | { kind: "pulls"; items: Pull[]; state: string; page: number; more: boolean }
  | { kind: "issues"; items: Issue[]; state: string; page: number; more: boolean }
  | { kind: "runs"; items: Run[]; state: string; page: number; more: boolean }
  | { kind: "pull"; data: PullData }
  | { kind: "issue"; data: IssueData }
  | { kind: "run"; data: RunData };

export const DETAIL_LIST = { pull: "pulls", issue: "issues", run: "runs" } as const;

/** The list a screen belongs to (a detail screen's back target). */
export const listOf = (screen: Screen): ListKind =>
  screen.kind === "pull" || screen.kind === "issue" || screen.kind === "run"
    ? DETAIL_LIST[screen.kind]
    : screen.kind;

export async function openList(
  kind: ListKind,
  state: string,
  page: number,
  ctx: ToolContext,
  repository: Repository,
): Promise<Screen> {
  const rows = ctx.config.panelRows;
  const paging = { limit: rows, page };
  if (kind === "pulls") {
    const found = await ctx.api.pulls(repository, state, paging);
    return {
      kind,
      items: found.items,
      state,
      page,
      more: found.truncated || found.items.length === rows,
    };
  }
  if (kind === "issues") {
    const found = await ctx.api.issues(repository, state, paging);
    return {
      kind,
      items: found.items,
      state,
      page,
      more: found.truncated || found.items.length === rows,
    };
  }
  const found = await ctx.api.runs(repository, undefined, paging);
  return {
    kind,
    items: found.items,
    state: "all",
    page,
    more: found.truncated || found.items.length === rows,
  };
}

export function openItem(
  kind: "pull" | "issue" | "run",
  id: number,
  ctx: ToolContext,
  repository: Repository,
  job?: number,
): Promise<Screen> {
  if (kind === "pull") return loadPull(ctx, repository, id).then((data) => ({ kind, data }));
  if (kind === "issue") return loadIssue(ctx, repository, id).then((data) => ({ kind, data }));
  return loadRun(ctx, repository, id, job).then((data) => ({ kind, data }));
}

/** Loads the screen again: the same list page, or the same item. */
export function reload(screen: Screen, ctx: ToolContext, repository: Repository): Promise<Screen> {
  switch (screen.kind) {
    case "pull":
      return openItem("pull", screen.data.pull.number, ctx, repository);
    case "issue":
      return openItem("issue", screen.data.issue.number, ctx, repository);
    case "run":
      return openItem("run", screen.data.run.id, ctx, repository, screen.data.log?.job.id);
    default:
      return openList(screen.kind, screen.state, screen.page, ctx, repository);
  }
}

/** The panel as plain text: what the saved session history keeps of it. */
export function summarize(screen: Screen, repository: string | undefined): string {
  const where = repository === undefined ? "" : ` in ${repository}`;
  switch (screen.kind) {
    case "pulls":
      return `Pull requests${where}: ${screen.items.map((p) => `#${p.number} ${p.title} (${p.state})`).join("; ") || "none"}`;
    case "issues":
      return `Issues${where}: ${screen.items.map((i) => `#${i.number} ${i.title} (${i.state})`).join("; ") || "none"}`;
    case "runs":
      return `Actions runs${where}: ${screen.items.map((r) => `${r.title || r.workflow} (${r.status})`).join("; ") || "none"}`;
    case "pull":
      return `Pull request #${screen.data.pull.number}${where}: ${screen.data.pull.title} (${screen.data.pull.state}, ${screen.data.pull.head} → ${screen.data.pull.base})`;
    case "issue":
      return `Issue #${screen.data.issue.number}${where}: ${screen.data.issue.title} (${screen.data.issue.state})`;
    default:
      return `Actions run ${screen.data.run.id}${where}: ${screen.data.run.title || screen.data.run.workflow} (${screen.data.run.status})`;
  }
}

export function draw(screen: Screen, look: Look): Node[] {
  const list = listOf(screen);
  const state = screen.kind === "pulls" || screen.kind === "issues" ? screen.state : "open";
  const head = tabs(look, list, state);
  switch (screen.kind) {
    case "pulls":
      return [...head, ...pullList(screen.items, look, screen.page, screen.more)];
    case "issues":
      return [...head, ...issueList(screen.items, look, screen.page, screen.more)];
    case "runs":
      return [...head, ...runList(screen.items, look, screen.page, screen.more)];
    case "pull":
      return [...head, pullCard(screen.data, look)];
    case "issue":
      return [...head, issueCard(screen.data, look)];
    default:
      return [...head, runCard(screen.data, look)];
  }
}
