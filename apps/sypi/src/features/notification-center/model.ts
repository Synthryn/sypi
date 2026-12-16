import type { CenterConfig } from "../../config/domains/center.ts";
import { inQuietHours, type Notice } from "../notifications/notifier.ts";
import type { ToastButton, ToastRequest, ToastSource, ToastTone } from "../toasts/hub.ts";

export const SOURCES: readonly ToastSource[] = [
  "run",
  "approval",
  "job",
  "plugin",
  "system",
  "subscription",
];
export const SEVERITIES: readonly ToastTone[] = ["danger", "warning", "success", "info"];

/** One thing the person was told, kept after the toast is gone. */
export interface Entry {
  readonly id: number;
  /** Epoch milliseconds. */
  readonly at: number;
  readonly source: ToastSource;
  readonly severity: ToastTone;
  readonly title: string;
  readonly text: string;
  /** The package that raised it, for a package's notification. */
  readonly from: string;
  readonly read: boolean;
  /** What the person can do about it, carried over from the toast or the notice. */
  readonly actions: readonly ToastButton[];
}

export const SESSION_RESUME = "session.resume";
export const JOB_OPEN = "jobs.open";

/** The label of the button a toast's own click becomes. */
function clickLabel(request: ToastRequest, words: CenterConfig): string {
  if (request.actionId === JOB_OPEN) return words.openJob;
  if (request.actionId === SESSION_RESUME) return words.openSession;
  return words.open;
}

export function entryFromToast(
  request: ToastRequest,
  id: number,
  at: number,
  words: CenterConfig,
): Entry {
  const click: readonly ToastButton[] =
    request.actionId === undefined
      ? []
      : [
          {
            label: clickLabel(request, words),
            actionId: request.actionId,
            ...(request.argument === undefined ? {} : { argument: request.argument }),
          },
        ];
  return {
    id,
    at,
    source: request.source ?? (request.actionId === JOB_OPEN ? "job" : "system"),
    severity: request.tone ?? "info",
    title: request.title ?? "",
    text: request.text,
    from: request.from ?? "",
    read: false,
    actions: [...click, ...(request.buttons ?? [])],
  };
}

/**
 * A notice as an entry. `shown`: the notice is about the session the window shows, where a job's
 * ending already raised a toast (kept by `entryFromToast`), so the job notice adds nothing. The
 * title and body come from the notifications settings, so nothing from the conversation is kept
 * here.
 */
export function entryFromNotice(
  notice: Notice,
  id: number,
  at: number,
  words: CenterConfig,
  shown: boolean,
): Entry | undefined {
  const base = { id, at, title: notice.title, text: notice.body, from: "", read: false } as const;
  if (notice.event === "jobFinished") {
    return shown
      ? undefined
      : {
          ...base,
          source: "job",
          severity: notice.failed === true ? "danger" : "success",
          actions: [],
        };
  }
  const open = (label: string): readonly ToastButton[] =>
    notice.sessionId === undefined
      ? []
      : [{ label, actionId: SESSION_RESUME, argument: notice.sessionId }];
  switch (notice.event) {
    case "paneFinished":
      return { ...base, source: "system", severity: "info", actions: [] };
    case "runFinished":
      return { ...base, source: "run", severity: "success", actions: open(words.openSession) };
    case "error":
      return { ...base, source: "run", severity: "danger", actions: open(words.openSession) };
    case "approval":
      return {
        ...base,
        source: "approval",
        severity: "warning",
        actions: open(words.viewApproval),
      };
    case "subscription":
      return { ...base, source: "subscription", severity: "info", actions: [] };
    case "question":
    case "planReady":
      return {
        ...base,
        source: "approval",
        severity: "warning",
        actions: open(words.openSession),
      };
  }
}

/** `entry` added to `entries` (newest first), keeping at most `limit`. */
export const append = (entries: readonly Entry[], entry: Entry, limit: number): readonly Entry[] =>
  [entry, ...entries].slice(0, limit);

export const unreadCount = (entries: readonly Entry[]): number =>
  entries.reduce((sum, entry) => sum + (entry.read ? 0 : 1), 0);

export const markAllRead = (entries: readonly Entry[]): readonly Entry[] =>
  unreadCount(entries) === 0 ? entries : entries.map((entry) => ({ ...entry, read: true }));

export interface Filter {
  readonly source: ToastSource | undefined;
  readonly severity: ToastTone | undefined;
  readonly query: string;
}

export function applyFilter(entries: readonly Entry[], filter: Filter): readonly Entry[] {
  const query = filter.query.trim().toLowerCase();
  return entries.filter(
    (entry) =>
      (filter.source === undefined || entry.source === filter.source) &&
      (filter.severity === undefined || entry.severity === filter.severity) &&
      (query === "" ||
        `${entry.title}\n${entry.text}\n${entry.from}`.toLowerCase().includes(query)),
  );
}

/** The next value after `current` in `all`, then back to none (`undefined`). */
export function cycle<T>(all: readonly T[], current: T | undefined): T | undefined {
  if (current === undefined) return all[0];
  return all[all.indexOf(current) + 1];
}

const pad = (n: number): string => String(n).padStart(2, "0");
const dayOf = (at: Date): string =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

export interface Day {
  readonly label: string;
  readonly entries: readonly Entry[];
}

/** Entries (newest first) under their day: today, yesterday, then the date. */
export function groupByDay(entries: readonly Entry[], now: number, words: CenterConfig): Day[] {
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  const label = (day: string): string =>
    day === dayOf(today) ? words.today : day === dayOf(yesterday) ? words.yesterday : day;
  const days: { label: string; entries: Entry[] }[] = [];
  for (const entry of entries) {
    const name = label(dayOf(new Date(entry.at)));
    const last = days.at(-1);
    if (last?.label === name) last.entries.push(entry);
    else days.push({ label: name, entries: [entry] });
  }
  return days;
}

/** Whether toasts are held right now: switched on by hand, or inside the daily schedule. */
export function quiet(manual: boolean, words: CenterConfig, at: Date): boolean {
  const { schedule } = words;
  return manual || (schedule.enabled && inQuietHours(at, schedule.from, schedule.to));
}

export const sourceName = (words: CenterConfig, source: ToastSource): string =>
  ({
    run: words.sourceRun,
    approval: words.sourceApproval,
    job: words.sourceJob,
    plugin: words.sourcePlugin,
    system: words.sourceSystem,
    subscription: words.sourceSubscription,
  })[source];

export const sourceIcon = (words: CenterConfig, source: ToastSource): string =>
  ({
    run: words.iconRun,
    approval: words.iconApproval,
    job: words.iconJob,
    plugin: words.iconPlugin,
    system: words.iconSystem,
    subscription: words.iconSubscription,
  })[source];
