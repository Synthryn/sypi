import type { Check, CheckState, ChangedFile, Job, PullDetail, Pull, Run } from "./models.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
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
  running: "▶",
  waiting: "…",
  blocked: "…",
};
export const runIcon = (status: string): string => RUN_ICON[status] ?? "?";
const title = (number: number, value: string) => `#${number}  ${clip(value, 120)}`;

function pullLine(pull: Pull): string {
  return dot([
    PULL_CHIP[pull.state],
    pull.author,
    pull.head && pull.base ? `${pull.head} → ${pull.base}` : pull.head || pull.base,
  ]);
}

/** One pull request: state chip, author, branches, check results and the changed-file list. */
export function pullCard(
  pull: PullDetail,
  files: readonly ChangedFile[],
  checks: { state: CheckState | null; checks: readonly Check[] } | null,
  notes: readonly string[],
): Node {
  const id = `pull-${pull.number}`;
  const size = dot([
    pull.changedFiles !== null && `${pull.changedFiles} files`,
    pull.additions !== null && pull.deletions !== null && `+${pull.additions} −${pull.deletions}`,
    pull.comments !== null && `${pull.comments} comments`,
    pull.labels.length > 0 && pull.labels.join(", "),
    pull.mergeable === false && "has conflicts",
  ]);
  const children: Node[] = [text(`${id}-state`, pullLine(pull))];
  if (size) children.push(text(`${id}-size`, size));
  if (pull.body) children.push(text(`${id}-body`, clip(pull.body, 400)));
  if (checks?.state)
    children.push(
      text(
        `${id}-checks`,
        [
          `Checks  ${CHECK_ICON[checks.state]} ${checks.state}`,
          ...checks.checks.map((entry) => `${CHECK_ICON[entry.state]} ${clip(entry.name, 80)}`),
        ].join("\n"),
      ),
    );
  if (files.length > 0)
    children.push({
      kind: "group",
      nodeId: `${id}-files`,
      label: `Files changed (${pull.changedFiles ?? files.length})`,
      children: files.map((file, index) =>
        text(
          `${id}-file-${index}`,
          `${file.status.slice(0, 1).toUpperCase() || "M"}  ${clip(file.path, 160)}  +${file.additions} −${file.deletions}`,
        ),
      ),
    });
  if (pull.url) children.push(text(`${id}-url`, pull.url));
  if (notes.length > 0) children.push(text(`${id}-notes`, notes.join("\n")));
  return { kind: "group", nodeId: id, label: title(pull.number, pull.title), children };
}

export function pullList(pulls: readonly Pull[], truncated: boolean): Node {
  const children = pulls.map((pull) =>
    text(`pull-${pull.number}`, `#${pull.number}  ${clip(pull.title, 120)}\n${pullLine(pull)}`),
  );
  if (pulls.length === 0) children.push(text("none", "No pull requests match."));
  if (truncated) children.push(text("more", "More results exist; the response was cut off."));
  return { kind: "group", nodeId: "pulls", label: `Pull requests (${pulls.length})`, children };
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
          `${runIcon(entry.status)} ${clip(entry.name, 100)}  (job ${entry.id})`,
          ...entry.steps.map((step) => `    ${runIcon(step.status)} ${clip(step.name, 100)}`),
        ].join("\n"),
      ),
    );
  if (run.url) children.push(text(`${id}-url`, run.url));
  if (notes.length > 0) children.push(text(`${id}-notes`, notes.join("\n")));
  return {
    kind: "group",
    nodeId: id,
    label: `Run ${run.number === null ? run.id : `#${run.number}`}  ${clip(run.title || run.workflow, 120)}`,
    children,
  };
}

export function runList(runs: readonly Run[], truncated: boolean): Node {
  const children = runs.map((run) =>
    text(
      `run-${run.id}`,
      `Run ${run.number === null ? run.id : `#${run.number}`}  ${clip(run.title || run.workflow, 120)}\n${runLine(run)}  ·  id ${run.id}`,
    ),
  );
  if (runs.length === 0) children.push(text("none", "No runs match."));
  if (truncated) children.push(text("more", "More results exist; the response was cut off."));
  return { kind: "group", nodeId: "runs", label: `Actions runs (${runs.length})`, children };
}
