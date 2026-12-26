import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import type { SubscriptionConfig } from "../../config/domains/subscription.ts";
import type { ControlResult } from "../../runtime/control.ts";
import type { SubscriptionSource } from "../../runtime/subscription.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export const SUBSCRIPTION_ACTIONS = {
  resume: "subscription.resume",
  cancel: "subscription.cancel",
} as const;

const SHORT = ["d", "h", "m", "s"] as const;
const LONG = [
  ["day", "days"],
  ["hour", "hours"],
  ["minute", "minutes"],
  ["second", "seconds"],
] as const;

const two = (value: number) => String(value).padStart(2, "0");

/** `1h 05m`, `01:05:00` or `1 hour 5 minutes` for a span; never negative. */
export function formatCountdown(
  milliseconds: number,
  format: SubscriptionConfig["countdownFormat"],
): string {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  const units = [
    Math.floor(total / 86_400),
    Math.floor((total % 86_400) / 3600),
    Math.floor((total % 3600) / 60),
    total % 60,
  ] as const;
  if (format === "clock")
    return `${two(units[0] * 24 + units[1])}:${two(units[2])}:${two(units[3])}`;
  // The largest non-zero unit and the one below it.
  const found = units.findIndex((value) => value > 0);
  const lead = found < 0 ? 3 : found;
  const show = (index: number, padded: boolean): string => {
    const value = units[index] ?? 0;
    if (format === "compact") return `${padded ? two(value) : value}${SHORT[index]}`;
    return `${value} ${LONG[index]?.[value === 1 ? 0 : 1]}`;
  };
  const next = lead < 3 && (format === "compact" || (units[lead + 1] ?? 0) > 0) ? lead + 1 : -1;
  return next < 0 ? show(lead, false) : `${show(lead, false)} ${show(next, true)}`;
}

/** The pause that ends first, with what is left of it; `resuming` once the reset time has passed. */
export interface PauseSummary {
  readonly view: SubscriptionPauseView;
  readonly remainingMs: number;
  readonly resuming: boolean;
}

export function nextPause(
  pauses: readonly SubscriptionPauseView[],
  now: number,
): PauseSummary | undefined {
  let best: SubscriptionPauseView | undefined;
  for (const view of pauses)
    if (best === undefined || Date.parse(view.resumeAt) < Date.parse(best.resumeAt)) best = view;
  if (best === undefined) return undefined;
  const remainingMs = Date.parse(best.resumeAt) - now;
  return { view: best, remainingMs, resuming: remainingMs <= 0 };
}

/** `template` with `{window}`, `{provider}`, `{account}`, `{plan}` and `{countdown}` filled in. */
function fillPause(template: string, summary: PauseSummary, config: SubscriptionConfig): string {
  const values: Record<string, string> = {
    // A rate limit that names no usage window ("retry": it only states a wait) is just that.
    window: ["unknown", "retry"].includes(summary.view.window) ? "rate" : summary.view.window,
    account: summary.view.accountId,
    provider: summary.view.provider,
    plan: summary.view.plan ?? "",
    countdown: formatCountdown(summary.remainingMs, config.countdownFormat),
  };
  return template.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
}

/** The status segment's text, or `null` (hidden) when nothing is paused or the feature is off. */
export function segmentText(
  pauses: readonly SubscriptionPauseView[],
  now: number,
  config: SubscriptionConfig,
): string | null {
  const summary = config.enabled ? nextPause(pauses, now) : undefined;
  if (summary === undefined) return null;
  return summary.resuming ? config.resuming : fillPause(config.segment, summary, config);
}

export function bannerText(summary: PauseSummary, config: SubscriptionConfig): string {
  return summary.resuming ? config.resuming : fillPause(config.bannerText, summary, config);
}

interface SubscriptionUi {
  readonly sending: boolean;
  readonly failure: string | undefined;
}

export interface SubscriptionControl {
  readonly ui: Store<SubscriptionUi>;
  /** Resume or cancel the pause that ends first; refused when nothing is paused. */
  readonly resume: () => Promise<ControlResult>;
  readonly cancel: () => Promise<ControlResult>;
}

export function createSubscriptionControl(
  source: SubscriptionSource,
  now: () => number = Date.now,
): SubscriptionControl {
  const ui = createStore<SubscriptionUi>({ sending: false, failure: undefined });
  const act = async (kind: "resume" | "cancel"): Promise<ControlResult> => {
    const target = nextPause(source.pauses.get(), now());
    if (target === undefined) return { ok: false, reason: "no subscription is paused" };
    if (ui.get().sending) return { ok: false, reason: "an answer is being sent" };
    ui.set({ sending: true, failure: undefined });
    const result = await source[kind](target.view.key);
    ui.set({ sending: false, failure: result.ok ? undefined : result.reason });
    return result;
  };
  return { ui, resume: () => act("resume"), cancel: () => act("cancel") };
}
