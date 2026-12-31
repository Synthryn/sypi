import { button, text, type Node } from "./nodes.ts";
import type { Settings } from "./settings.ts";
import type { Checklist, Pending } from "./checklist.ts";
import type { Data, Entry } from "./store.ts";
import { oneLine, clip, spendText } from "@synthryn/sypi/sdk/host";

export const COMMAND = "heartbeat";
export const IDLE =
  "Use /heartbeat to start periodic check-ins: the agent works through your checklist file in the background and you hear about it only when something needs attention.";
export const PATH_BYTES = 512;

/** The id of the wake request: the host wakes the package's command at this time (see docs/plugin-sdk.md). */
const wakeNodeId = (at: number) => `wake:${at}:${COMMAND}`;

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (time: number) => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/** `today 10:50`, `tomorrow 09:00`, `Mon 09:00` (local time). */
export function whenText(at: number, now: number): string {
  const date = new Date(at);
  const days = Math.round((dayOf(at) - dayOf(now)) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : (DAYS[date.getDay()] ?? "");
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function inText(at: number, now: number): string {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return "due now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `in ${hours} h${minutes % 60 === 0 ? "" : ` ${minutes % 60} min`}`;
}

const MARK = { quiet: "Quiet", alert: "Needs attention", failed: "Failed", skipped: "Skipped" };
const line = (entry: Entry, now: number) =>
  `${MARK[entry.outcome]} ${whenText(entry.at, now)}${entry.manual ? " (run now)" : ""}${
    entry.text === "" ? "" : `: ${clip(oneLine(entry.text), 300)}`
  }`;

export interface Shown {
  readonly data: Data;
  readonly settings: Settings;
  readonly now: number;
  readonly notice: string;
  readonly draft: string;
  readonly checklist: string;
  readonly pending: Checklist["pending"];
}

function summary({ data, now }: Shown): string {
  if (!data.started) return IDLE;
  if (data.paused || data.next === null) return "Paused: no check-ins are due until you resume.";
  return `Next check-in ${whenText(data.next, now)} (${inText(data.next, now)}).`;
}

/** The wake request while a check-in is due some time: a view without it would cancel the one before. */
const wakeRequest = ({ paused, next }: Data, argument = "beat"): Node[] =>
  paused || next === null ? [] : [text(wakeNodeId(next), argument)];

/** A view of its own for the approval: the whole text a check-in would follow, then the button that allows exactly it. */
export const approvalChildren = ({ data, notice }: Shown, pending: Pending): Node[] => [
  text("status", notice),
  text("path", `${pending.path}\nCheck-ins follow this text without asking, until it changes:`),
  text("pending", pending.text),
  ...wakeRequest(data, "beat (the next check-in stays due)"),
  {
    kind: "button",
    nodeId: `approve:${pending.hash}`,
    label: "Approve checklist",
    icon: "jobs",
    approves: true,
  },
  button("refresh", "Back", "refresh"),
];

/** The panel's nodes; the last is the wake request. */
export function panelChildren(shown: Shown): Node[] {
  const { data, settings, now } = shown;
  const last = data.history[0];
  const shownHistory = data.history.slice(0, settings.historySize);
  return [
    text("status", shown.notice === "" ? summary(shown) : shown.notice),
    text(
      "plan",
      `Every ${settings.intervalMinutes} min${
        settings.window === null ? "" : `, active ${hoursText(settings)}`
      }.${settings.hoursProblem === "" ? "" : ` ${settings.hoursProblem}`}`,
    ),
    text("last", last === undefined ? "Last: no check-in yet." : `Last: ${line(last, now)}`),
    text("checklist", shown.checklist),
    ...(shown.pending === undefined ? [] : [button("review", "Read and approve", "jobs")]),
    ...(data.started
      ? [
          text(
            "spent",
            `Used ${spendText(data.spend)}.${
              data.expires === null || data.expires === 0
                ? ""
                : ` Expires ${new Date(data.expires).toDateString()}.`
            }`,
          ),
        ]
      : []),
    data.paused
      ? button("resume", data.started ? "Resume" : "Start", "jobs")
      : button("pause", "Pause", "stop"),
    button("client:run:heartbeat now", "Run now", "bolt"),
    {
      kind: "group",
      nodeId: "history",
      label: `History (${shownHistory.length})`,
      children:
        shownHistory.length === 0
          ? [text("none", "No check-ins yet.")]
          : shownHistory.map((entry, index) => text(`entry:${index}`, line(entry, now))),
    },
    {
      kind: "input",
      nodeId: "path",
      label: "Checklist file (blank: use the setting)",
      value: shown.draft,
      maxBytes: PATH_BYTES,
    },
    button("savepath", "Save path", "edit"),
    button("refresh", "Refresh", "refresh"),
    ...wakeRequest(data),
  ];
}

function hoursText({ window }: Settings): string {
  const at = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
  return window === null ? "" : `${at(window.from)}-${at(window.to)}`;
}

export const fallbackText = (shown: Shown): string =>
  [shown.notice || summary(shown), ...shown.data.history.slice(0, 3).map((e) => line(e, shown.now))]
    .filter(Boolean)
    .join("\n");
