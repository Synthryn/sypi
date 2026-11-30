import { button, text, type Node } from "./nodes.ts";
import type { Settings } from "./settings.ts";
import type { Data, Entry } from "./store.ts";

export const COMMAND = "heartbeat";
export const IDLE =
  "Use /heartbeat to start periodic check-ins: the agent works through your checklist file in the background and you hear about it only when something needs attention.";
export const PATH_BYTES = 512;

/** The id of the wake request: the host wakes the package's command at this time (see docs/plugin-sdk.md). */
export const wakeNodeId = (at: number) => `wake:${at}:${COMMAND}`;

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const oneLine = (value: string) => value.replaceAll(/\s+/gu, " ").trim();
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

/** `in 25 min`, `in 3 h 10 min`, `due now`. */
export function inText(at: number, now: number): string {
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
  /** What the checklist lookup found, as one line. */
  readonly checklist: string;
}

function summary({ data, now }: Shown): string {
  if (!data.started) return IDLE;
  if (data.paused || data.next === null) return "Paused: no check-ins are due until you resume.";
  return `Next check-in ${whenText(data.next, now)} (${inText(data.next, now)}).`;
}

/** The panel's nodes; the last is the wake request while a check-in is due some time. */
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
    data.paused
      ? button("resume", data.started ? "Resume" : "Start", "jobs")
      : button("pause", "Pause", "stop"),
    button("client:insert:/heartbeat now", "Run now", "bolt"),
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
    ...(data.paused || data.next === null ? [] : [text(wakeNodeId(data.next), "beat")]),
  ];
}

function hoursText({ window }: Settings): string {
  const at = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
  return window === null ? "" : `${at(window.from)}-${at(window.to)}`;
}

/** The text shown where the panel cannot be drawn. */
export const fallbackText = (shown: Shown): string =>
  [shown.notice || summary(shown), ...shown.data.history.slice(0, 3).map((e) => line(e, shown.now))]
    .filter(Boolean)
    .join("\n");
