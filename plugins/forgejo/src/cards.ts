import type { Configuration, Tone } from "./config.ts";
import type { IssueData, PullData, RunData } from "./load.ts";
import type { CheckState, Issue, Pull, PullState, Run } from "./models.ts";
import {
  badgesNode,
  button,
  choiceNode,
  clip,
  codeNode,
  diffNode,
  group,
  tableNode,
  text,
  type Drawn,
  type Node,
} from "./nodes.ts";
import { checkRows, day, fileRows, jobRows, runLabel } from "./render.ts";

export interface Look {
  readonly config: Configuration;
  readonly drawn: Drawn;
}

const dot = (parts: readonly (string | false | null | undefined)[]) =>
  parts.filter((part) => part).join("  ·  ");
/** A node id is at most 256 bytes. */
const ID_BYTES = 240;
const rowsNode = (
  nodeId: string,
  table: { columns: string[]; rows: string[][] },
  drawn: Drawn,
): Node => tableNode(nodeId, table.columns, table.rows, drawn);

export const PULL_CHIP: Record<PullState, string> = {
  open: "● open",
  merged: "◆ merged",
  closed: "✕ closed",
  draft: "◌ draft",
};
const PULL_TONE: Record<PullState, Tone> = {
  open: "success",
  merged: "info",
  closed: "danger",
  draft: "neutral",
};
export const CHECK_TONE: Record<CheckState, Tone> = {
  success: "success",
  failure: "danger",
  warning: "warning",
  pending: "info",
};
const RUN_ICON: Record<string, string> = {
  success: "✓",
  failure: "✗",
  cancelled: "⊘",
  skipped: "–",
  running: "▶",
  waiting: "…",
  blocked: "…",
};
const RUN_TONE: Record<string, Tone> = {
  success: "success",
  failure: "danger",
  running: "info",
  waiting: "warning",
  blocked: "warning",
};
export const runIcon = (status: string): string => RUN_ICON[status] ?? "?";
const runChip = (status: string) => `${runIcon(status)} ${status}`;

/** The button that copies a link, when the link fits a node id. */
function copyButton(look: Look, url: string): Node[] {
  const nodeId = `client:copy:${url}`;
  return url !== "" && Buffer.byteLength(nodeId) <= ID_BYTES
    ? [button(nodeId, look.config.labels.copy)]
    : [];
}
const actions = (look: Look, ...extra: Node[]): Node => ({
  kind: "group",
  nodeId: "actions",
  label: "Actions",
  children: [
    ...extra,
    button("refresh", look.config.labels.refresh),
    button("back", look.config.labels.back),
  ],
});

/** The first `files` files of a unified diff, each from its first hunk and cut to `lines` lines. */
export function diffSections(diff: string, files: number, lines: number) {
  return diff
    .split(/^(?=diff --git )/mu)
    .filter((part) => part.startsWith("diff --git "))
    .slice(0, files)
    .map((part) => {
      const path = /^diff --git a\/.* b\/(.*)$/mu.exec(part)?.[1] ?? "";
      const from = part.search(/^@@/mu);
      const all = (from < 0 ? part : part.slice(from)).trimEnd().split("\n");
      return { path, text: `${all.slice(0, lines).join("\n")}${all.length > lines ? "\n…" : ""}` };
    });
}

function reviewNodes(data: PullData): Node[] {
  const verdict: Record<string, string> = {
    APPROVED: "approved",
    REQUEST_CHANGES: "requested changes",
    COMMENT: "commented",
    PENDING: "pending",
  };
  const lines = [
    ...data.reviews
      .filter((entry) => entry.state !== "PENDING" || entry.body !== "")
      .map((entry, at) =>
        text(
          `review-${at}`,
          `${entry.author} ${verdict[entry.state] ?? entry.state.toLowerCase()}${entry.body ? `: ${clip(entry.body, 300)}` : ""}`,
        ),
      ),
    ...data.comments.map((entry, at) =>
      text(
        `review-comment-${at}`,
        `${entry.path}${entry.line === null ? "" : `:${entry.line}`}  ${entry.author}: ${clip(entry.body, 300)}`,
      ),
    ),
  ];
  return lines.length === 0 ? [] : [group("reviews", `Reviews (${data.reviews.length})`, lines)];
}

/** One pull request: chips, facts, checks, files, diffs, reviews and what can be done with it. */
export function pullCard(data: PullData, look: Look): Node {
  const { pull } = data;
  const { config, drawn } = look;
  const chips = [
    { label: PULL_CHIP[pull.state], tone: PULL_TONE[pull.state] },
    ...(data.checks?.state
      ? [{ label: `checks ${data.checks.state}`, tone: CHECK_TONE[data.checks.state] }]
      : []),
    ...(pull.mergeable === false ? [{ label: "has conflicts", tone: "danger" as const }] : []),
    ...pull.labels.slice(0, 8).map((name) => ({ label: name, tone: "neutral" as const })),
  ];
  const facts = dot([
    pull.author,
    pull.head && pull.base ? `${pull.head} → ${pull.base}` : pull.head || pull.base,
    pull.changedFiles !== null && `${pull.changedFiles} files`,
    pull.additions !== null && pull.deletions !== null && `+${pull.additions} −${pull.deletions}`,
    pull.comments !== null && `${pull.comments} comments`,
  ]);
  const children: Node[] = [badgesNode("chips", chips, drawn), text("facts", facts)];
  if (pull.body) children.push(text("body", clip(pull.body, 600)));
  if (data.checks && data.checks.checks.length > 0)
    children.push(rowsNode("checks", checkRows(data.checks.checks), drawn));
  if (data.files.length > 0) children.push(rowsNode("files", fileRows(data.files), drawn));
  for (const [at, section] of diffSections(data.diff, config.diffFiles, config.diffLines).entries())
    children.push(diffNode(`diff-${at}`, section.path, section.text, drawn));
  children.push(...reviewNodes(data));
  if (data.notes.length > 0) children.push(text("notes", data.notes.join("\n")));
  const mergeable = pull.state === "open" && pull.mergeable !== false;
  children.push(
    actions(
      look,
      ...(mergeable ? [button(`merge:${pull.number}`, config.labels.merge)] : []),
      ...copyButton(look, pull.url),
    ),
  );
  return group(`pull-${pull.number}`, `#${pull.number}  ${pull.title}`, children);
}

export function issueCard(data: IssueData, look: Look): Node {
  const { issue } = data;
  const children: Node[] = [
    badgesNode(
      "chips",
      [
        {
          label: issue.state === "open" ? "● open" : "✕ closed",
          tone: issue.state === "open" ? "success" : "danger",
        },
        ...issue.labels.slice(0, 8).map((name) => ({ label: name, tone: "neutral" as const })),
      ],
      look.drawn,
    ),
    text("facts", dot([issue.author, issue.comments !== null && `${issue.comments} comments`])),
  ];
  if (issue.body) children.push(text("body", clip(issue.body, 800)));
  if (data.comments.length > 0)
    children.push(
      group(
        "comments",
        `Comments (${data.comments.length})`,
        data.comments.map((entry, at) =>
          text(
            `comment-${at}`,
            `${entry.author}  ${day(entry.createdAt)}: ${clip(entry.body, 400)}`,
          ),
        ),
      ),
    );
  if (data.notes.length > 0) children.push(text("notes", data.notes.join("\n")));
  children.push(actions(look, ...copyButton(look, issue.url)));
  return group(`issue-${issue.number}`, `#${issue.number}  ${issue.title}`, children);
}

export function runCard(data: RunData, look: Look): Node {
  const { run, jobs, log } = data;
  const children: Node[] = [
    badgesNode(
      "chips",
      [{ label: runChip(run.status), tone: RUN_TONE[run.status] ?? "neutral" }],
      look.drawn,
    ),
    text("facts", dot([run.workflow, run.branch, run.event, run.sha, run.actor])),
  ];
  if (jobs.length > 0) {
    children.push(rowsNode("jobs", jobRows(jobs), look.drawn));
    children.push(
      group(
        "job-logs",
        "Logs",
        jobs.map((entry) =>
          button(`log:${entry.id}`, `${runIcon(entry.status)} ${clip(entry.name, 60)}`),
        ),
      ),
    );
  }
  if (log)
    children.push(
      codeNode(
        "log",
        "",
        `${log.job.name}${log.cut ? " (end of the log)" : ""}\n${log.text}`,
        look.drawn,
      ),
    );
  if (data.notes.length > 0) children.push(text("notes", data.notes.join("\n")));
  children.push(
    actions(
      look,
      button(`rerun:${run.id}`, look.config.labels.rerun),
      ...copyButton(look, run.url),
    ),
  );
  return group(`run-${run.id}`, `Run ${runLabel(run)}  ${run.title || run.workflow}`, children);
}

export type ListKind = "pulls" | "issues" | "runs";
export const TABS = [
  { id: "pulls", label: "Pull requests" },
  { id: "issues", label: "Issues" },
  { id: "runs", label: "Actions" },
] as const;
export const STATES = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
] as const;

export function tabs(look: Look, kind: ListKind, state: string): Node[] {
  return [
    choiceNode("tab", "Show", TABS, kind, look.drawn),
    ...(kind === "runs" ? [] : [choiceNode("state", "State", STATES, state, look.drawn)]),
  ];
}

const opener = (kind: string, id: number, label: string) =>
  button(`open:${kind}:${id}`, clip(label, 80));
function paged(look: Look, page: number, more: boolean): Node[] {
  return [
    ...(page > 1 ? [button("prev", look.config.labels.previous)] : []),
    ...(more ? [button("next", look.config.labels.next)] : []),
    button("refresh", look.config.labels.refresh),
  ];
}

export function pullList(items: readonly Pull[], look: Look, page: number, more: boolean): Node[] {
  const rows = items.map((p) => [
    `#${p.number}`,
    clip(p.title, 80),
    PULL_CHIP[p.state],
    p.author,
    p.head && p.base ? `${p.head} → ${p.base}` : p.head,
  ]);
  return [
    items.length === 0
      ? text("none", "No pull requests match.")
      : tableNode("list", ["#", "title", "state", "author", "branch"], rows, look.drawn),
    group(
      "opens",
      "Open",
      items.map((p) => opener("pull", p.number, `#${p.number} ${p.title}`)),
    ),
    group("paging", "Page", paged(look, page, more)),
  ];
}
export function issueList(
  items: readonly Issue[],
  look: Look,
  page: number,
  more: boolean,
): Node[] {
  const rows = items.map((i) => [
    `#${i.number}`,
    clip(i.title, 80),
    i.state === "open" ? "● open" : "✕ closed",
    i.author,
    i.labels.join(", "),
  ]);
  return [
    items.length === 0
      ? text("none", "No issues match.")
      : tableNode("list", ["#", "title", "state", "author", "labels"], rows, look.drawn),
    group(
      "opens",
      "Open",
      items.map((i) => opener("issue", i.number, `#${i.number} ${i.title}`)),
    ),
    group("paging", "Page", paged(look, page, more)),
  ];
}
export function runList(items: readonly Run[], look: Look, page: number, more: boolean): Node[] {
  const rows = items.map((r) => [
    runLabel(r),
    clip(r.title || r.workflow, 80),
    runChip(r.status),
    r.branch,
    dot([r.event, r.sha]),
  ]);
  return [
    items.length === 0
      ? text("none", "No runs match.")
      : tableNode("list", ["run", "title", "status", "branch", "event"], rows, look.drawn),
    group(
      "opens",
      "Open",
      items.map((r) => opener("run", r.id, `${runLabel(r)} ${r.title || r.workflow}`)),
    ),
    group("paging", "Page", paged(look, page, more)),
  ];
}

export interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly preview: string;
}
/** The approval card: Post sends exactly the previewed request, Discard drops it. */
export function approvalCard(entry: Waiting, look: Look): Node {
  return group(`write-${entry.id}`, `Approve: ${entry.action}`, [
    text(`write-${entry.id}-target`, entry.target),
    text(`write-${entry.id}-preview`, entry.preview),
    button(`approve-${entry.id}`, look.config.labels.post),
    button(`discard-${entry.id}`, look.config.labels.discard),
  ]);
}
