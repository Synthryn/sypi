import type {
  Check,
  CheckState,
  ChangedFile,
  Job,
  Pull,
  PullDetail,
  ReviewComment,
  Run,
} from "./models.ts";
import { runLabel } from "./render.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; icon?: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

const dot = (parts: readonly (string | false | null | undefined)[]) =>
  parts.filter((part) => part).join("  ·  ");
const text = (nodeId: string, value: string): Node => ({ kind: "text", nodeId, text: value });

const PULL_CHIP = { open: "● Open", merged: "◆ Merged", closed: "✕ Closed", draft: "◌ Draft" };
const CHECK_ICON: Record<CheckState, string> = {
  success: "✓",
  failure: "✗",
  warning: "!",
  pending: "…",
};
const RUN_ICON: Record<string, string> = {
  success: "✓",
  failure: "✗",
  cancelled: "⊘",
  skipped: "–",
  in_progress: "▶",
  queued: "…",
  timed_out: "✗",
};
const runIcon = (status: string): string => RUN_ICON[status] ?? "?";
const title = (number: number, value: string) => `#${number}  ${clipLine(value, 120)}`;
const none = (id: string, what: string) => text(id, `No ${what} match.`);
const more = text("more", "More results exist; the response was cut off.");

const pullLine = (pull: Pull) =>
  dot([
    PULL_CHIP[pull.state],
    pull.author,
    pull.head && pull.base && `${pull.head} → ${pull.base}`,
  ]);

export interface Checks {
  readonly state: CheckState | null;
  readonly checks: readonly Check[];
}

/** One pull request: state chip, branches, check results, review comments and the changed files. */
export function pullCard(
  pull: PullDetail,
  files: readonly ChangedFile[],
  checks: Checks | null,
  reviews: readonly ReviewComment[],
  notes: readonly string[],
): Node {
  const id = `pull-${pull.number}`;
  const size = dot([
    pull.changedFiles !== null && `${pull.changedFiles} files`,
    pull.additions !== null && pull.deletions !== null && `+${pull.additions} −${pull.deletions}`,
    pull.comments !== null && `${pull.comments} comments`,
    pull.reviewComments !== null && `${pull.reviewComments} review comments`,
    pull.labels.length > 0 && pull.labels.join(", "),
    pull.mergeable === false && "has conflicts",
    pull.mergeable === true && pull.mergeState === "blocked" && "blocked",
  ]);
  const children: Node[] = [text(`${id}-state`, pullLine(pull))];
  if (size) children.push(text(`${id}-size`, size));
  if (pull.body) children.push(text(`${id}-body`, clipLine(pull.body, 400)));
  if (checks?.state)
    children.push(
      text(
        `${id}-checks`,
        [
          `Checks  ${CHECK_ICON[checks.state]} ${checks.state}`,
          ...checks.checks.map((entry) => `${CHECK_ICON[entry.state]} ${clipLine(entry.name, 80)}`),
        ].join("\n"),
      ),
    );
  if (reviews.length > 0)
    children.push({
      kind: "group",
      nodeId: `${id}-reviews`,
      label: `Review comments (${pull.reviewComments ?? reviews.length})`,
      children: reviews.map((entry, index) =>
        text(
          `${id}-review-${index}`,
          `${entry.author}  ${clipLine(entry.path, 120)}${entry.line === null ? "" : `:${entry.line}`}\n${clipLine(entry.body, 240)}`,
        ),
      ),
    });
  if (files.length > 0)
    children.push({
      kind: "group",
      nodeId: `${id}-files`,
      label: `Files changed (${pull.changedFiles ?? files.length})`,
      children: files.map((file, index) =>
        text(
          `${id}-file-${index}`,
          `${file.status.slice(0, 1).toUpperCase() || "M"}  ${clipLine(file.path, 160)}  +${file.additions} −${file.deletions}`,
        ),
      ),
    });
  if (pull.url) children.push(text(`${id}-url`, pull.url));
  if (notes.length > 0) children.push(text(`${id}-notes`, notes.join("\n")));
  return { kind: "group", nodeId: id, label: title(pull.number, pull.title), children };
}

export function pullList(
  pulls: readonly Pull[],
  truncated: boolean,
  heading = "Pull requests",
): Node {
  const children = pulls.map((pull) =>
    text(`pull-${pull.number}`, `#${pull.number}  ${clipLine(pull.title, 120)}\n${pullLine(pull)}`),
  );
  if (pulls.length === 0) children.push(none("none", "pull requests"));
  if (truncated) children.push(more);
  return { kind: "group", nodeId: "pulls", label: `${heading} (${pulls.length})`, children };
}

const runLine = (run: Run) =>
  dot([`${runIcon(run.status)} ${run.status}`, run.branch, run.event, run.sha, run.actor]);

export function runCard(run: Run, jobs: readonly Job[], notes: readonly string[]): Node {
  const id = `run-${run.id}`;
  const children: Node[] = [text(`${id}-state`, runLine(run))];
  if (run.workflow) children.push(text(`${id}-workflow`, run.workflow));
  for (const entry of jobs)
    children.push(
      text(
        `${id}-job-${entry.id}`,
        [
          `${runIcon(entry.status)} ${clipLine(entry.name, 100)}  (job ${entry.id})`,
          ...entry.steps.map((step) => `    ${runIcon(step.status)} ${clipLine(step.name, 100)}`),
        ].join("\n"),
      ),
    );
  if (run.url) children.push(text(`${id}-url`, run.url));
  if (notes.length > 0) children.push(text(`${id}-notes`, notes.join("\n")));
  return {
    kind: "group",
    nodeId: id,
    label: `Run ${runLabel(run)}  ${clipLine(run.title || run.workflow, 120)}`,
    children,
  };
}

export function runList(runs: readonly Run[], truncated: boolean): Node {
  const children = runs.map((run) =>
    text(
      `run-${run.id}`,
      `Run ${runLabel(run)}  ${clipLine(run.title || run.workflow, 120)}\n${runLine(run)}  ·  id ${run.id}`,
    ),
  );
  if (runs.length === 0) children.push(none("none", "runs"));
  if (truncated) children.push(more);
  return { kind: "group", nodeId: "runs", label: `Actions runs (${runs.length})`, children };
}
