import { budgetOf, type Budget } from "@synthryn/sypi/sdk/host";

export interface Window {
  /** Minutes after local midnight. */
  readonly from: number;
  readonly to: number;
}

type Notify = "inbox" | "desktop" | "both" | "none";

interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly url: string;
}

export interface Settings extends Budget {
  readonly intervalMinutes: number;
  /** `null`: any time. */
  readonly window: Window | null;
  /** Set when the typed hours were not understood (they are then ignored). */
  readonly hoursProblem: string;
  readonly checklistPath: string;
  readonly quiet: string;
  readonly notify: Notify;
  /** The first consented POST destination, when posting is on. */
  readonly post: Destination | null;
  readonly historySize: number;
}

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;
const text = (value: unknown, fallback: string) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;

const HOURS = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/u;

/** `09:00-18:00` (or `22:00-06:00` across midnight); blank or equal ends mean any time. */
export function parseHours(value: string): { window: Window | null; problem: string } {
  const typed = value.replaceAll(/\s+/gu, "");
  if (typed === "") return { window: null, problem: "" };
  const found = HOURS.exec(typed);
  const [h1, m1, h2, m2] = (found?.slice(1) ?? []).map(Number) as [number, number, number, number];
  if (!found || h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59)
    return { window: null, problem: `Active hours “${value}” are not like 09:00-18:00; ignored.` };
  const from = h1 * 60 + m1;
  const to = h2 * 60 + m2;
  return { window: from === to ? null : { from, to }, problem: "" };
}

const minutesOf = (time: number) => {
  const date = new Date(time);
  return date.getHours() * 60 + date.getMinutes();
};

export function inWindow(window: Window | null, time: number): boolean {
  if (window === null) return true;
  const minute = minutesOf(time);
  return window.from < window.to
    ? minute >= window.from && minute < window.to
    : minute >= window.from || minute < window.to;
}

/** `time` when it is inside the window, otherwise the next moment the window opens. */
export function opening(window: Window | null, time: number): number {
  if (inWindow(window, time) || window === null) return time;
  const date = new Date(time);
  const today = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = minutesOf(time) < window.from ? 0 : 1;
  return new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() + day,
    0,
    window.from,
  ).getTime();
}

function post(config: Record<string, unknown>): Destination | null {
  if (config["postToApi"] !== true || !Array.isArray(config["destinations"])) return null;
  for (const entry of config["destinations"] as Record<string, unknown>[]) {
    const { destinationId, destinationRevision, method, url } = entry ?? {};
    if (
      method === "POST" &&
      typeof destinationId === "string" &&
      typeof destinationRevision === "string" &&
      typeof url === "string"
    )
      return { destinationId, destinationRevision, url };
  }
  return null;
}

/** The profile's package settings with the manifest's defaults for what is missing or out of range. */
export function settingsOf(value: unknown): Settings {
  const config =
    value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const hours = parseHours(typeof config["activeHours"] === "string" ? config["activeHours"] : "");
  const notify = config["notify"];
  return {
    // A check-in every half hour passes the other packages' 2,000,000 within days.
    ...budgetOf({ usageBudget: 10_000_000, ...config }),
    intervalMinutes: clamp(config["intervalMinutes"], 5, 1440, 30),
    window: hours.window,
    hoursProblem: hours.problem,
    checklistPath: text(config["checklistPath"], "HEARTBEAT.md"),
    quiet: text(config["quietReply"], "HEARTBEAT_OK"),
    notify: notify === "desktop" || notify === "both" || notify === "none" ? notify : "inbox",
    post: post(config),
    historySize: clamp(config["historySize"], 1, 50, 10),
  };
}

/** The next check-in after `from`: one interval later, moved to the next opening of the active hours. */
export const nextBeat = (settings: Settings, from: number): number =>
  opening(settings.window, from + settings.intervalMinutes * 60_000);
