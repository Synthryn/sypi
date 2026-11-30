import { button, text, type Node } from "./nodes.ts";
import { inText, whenText } from "./rules.ts";
import type { Job } from "./store.ts";

export const COMMAND = "schedule";
export const IDLE =
  "Use /schedule to add (/schedule every weekday 9:00 run: summarize open PRs, /schedule in 20m remind me to check the deploy), list, pause, resume or delete scheduled prompts and reminders.";
export const DRAFT_BYTES = 2000;

/** The id of the wake request: the host wakes the package's command at this time (see docs/plugin-sdk.md). */
export const wakeNodeId = (at: number) => `wake:${at}:${COMMAND}`;

/** The earliest time a schedule that is not paused fires, or `undefined` when none will. */
export function earliest(jobs: readonly Job[]): number | undefined {
  const times = jobs.flatMap((job) => (job.paused || job.next === null ? [] : [job.next]));
  return times.length === 0 ? undefined : Math.min(...times);
}

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const oneLine = (value: string) => value.replaceAll(/\s+/gu, " ").trim();

/** One line on how the last run went. */
function lastLine(job: Job, now: number): string {
  if (job.last === undefined) return "";
  const mark = job.last.ok ? "Done" : "Failed";
  const summary = clip(oneLine(job.last.result), 120);
  return `${mark} ${whenText(job.last.at, now)}${job.last.jobId === "" ? "" : " (see /jobs)"}${summary === "" ? "" : `: ${summary}`}`;
}

function jobNode(job: Job, now: number, deleting: boolean): Node {
  const state = job.paused ? "paused" : job.next === null ? "done" : "";
  const next =
    job.next === null
      ? "Next: never (one-time schedule has fired)"
      : job.paused
        ? "Next: paused"
        : `Next: ${whenText(job.next, now)} · ${inText(job.next, now)}`;
  const last = lastLine(job, now);
  const children: Node[] = [
    text(
      `what:${job.id}`,
      `${job.kind === "run" ? "Run" : "Remind"}: ${clip(oneLine(job.text), 300)}`,
    ),
    text(`next:${job.id}`, next),
    ...(last === "" ? [] : [text(`last:${job.id}`, last)]),
    ...(deleting
      ? [
          button(`remove:${job.id}`, "Delete schedule", "trash"),
          button(`keep:${job.id}`, "Keep it"),
        ]
      : [
          ...(job.next === null
            ? []
            : [
                job.paused
                  ? button(`resume:${job.id}`, "Resume", "jobs")
                  : button(`pause:${job.id}`, "Pause", "stop"),
              ]),
          button(`client:insert:/schedule fire ${job.id}`, "Run now", "bolt"),
          ...(job.last === undefined || job.last.result === ""
            ? []
            : [
                button(`client:copy:payload:r${job.id}`, "Copy result", "copy"),
                text(`payload:r${job.id}`, job.last.result),
              ]),
          button(`delete:${job.id}`, "Delete", "trash"),
        ]),
  ];
  return {
    kind: "group",
    nodeId: `job:${job.id}`,
    label: `#${job.id} ${job.spec}${state === "" ? "" : ` (${state})`}`,
    children,
  };
}

export interface Shown {
  readonly jobs: readonly Job[];
  readonly now: number;
  readonly notice: string;
  readonly draft: string;
  readonly deleting?: number | undefined;
}

/** The panel's nodes; the last is the wake request while any schedule is waiting. */
export function panelChildren(shown: Shown): Node[] {
  const { jobs, now } = shown;
  const soonest = earliest(jobs);
  const summary =
    jobs.length === 0
      ? IDLE
      : `${jobs.length} schedule${jobs.length === 1 ? "" : "s"}${
          soonest === undefined
            ? ", none waiting"
            : `, next ${whenText(soonest, now)} (${inText(soonest, now)})`
        }`;
  return [
    text("status", shown.notice === "" ? summary : shown.notice),
    {
      kind: "input",
      nodeId: "draft",
      label: "New: every weekday 9:00 run: summarize open PRs",
      value: shown.draft,
      maxBytes: DRAFT_BYTES,
    },
    button("add", "Add schedule", "plus"),
    ...jobs.map((job) => jobNode(job, now, job.id === shown.deleting)),
    button("refresh", "Refresh", "refresh"),
    ...(soonest === undefined ? [] : [text(wakeNodeId(soonest), "fire")]),
  ];
}

/** The text shown where the panel cannot be drawn. */
export const fallbackText = (shown: Shown): string =>
  shown.jobs.length === 0
    ? shown.notice || IDLE
    : [
        shown.notice,
        ...shown.jobs.map(
          (job) =>
            `#${job.id} ${job.spec} — ${job.kind}: ${clip(oneLine(job.text), 80)} — ${
              job.paused ? "paused" : job.next === null ? "done" : whenText(job.next, shown.now)
            }`,
        ),
      ]
        .filter(Boolean)
        .join("\n");
