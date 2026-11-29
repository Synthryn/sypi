export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export interface Shown {
  readonly text: string;
  readonly tone: Tone;
  /**
   * What is published instead of `text` when the host can keep it current: it expands `{time:24}`,
   * `{time:12}` and `{left:<end epoch ms>}` itself and wakes once a minute while one is visible.
   */
  readonly template?: string;
}
/** A segment with nothing to say is hidden: empty text. */
export const HIDDEN: Shown = { text: "", tone: "neutral" };
const shown = (text: string, tone: Tone = "neutral"): Shown => ({ text, tone });

export interface Git {
  readonly branch: string;
  readonly dirty: number;
}
export function gitSegment(git: Git | null): Shown {
  if (!git) return HIDDEN;
  return shown(
    `⎇ ${git.branch}${git.dirty > 0 ? ` ±${git.dirty}` : ""}`,
    git.dirty > 0 ? "warning" : "neutral",
  );
}

/** Minute resolution: the host redraws it once a minute from the template, the plugin never wakes. */
export function clockSegment(at: number, clock24h: boolean): Shown {
  const date = new Date(at);
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const hours = date.getHours();
  const template = clock24h ? "{time:24}" : "{time:12}";
  if (clock24h) return { ...shown(`${String(hours).padStart(2, "0")}:${minutes}`), template };
  return {
    ...shown(`${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? "AM" : "PM"}`),
    template,
  };
}

export interface Battery {
  readonly percent: number;
  readonly charging: boolean;
}
export function batterySegment(battery: Battery | null): Shown {
  if (!battery) return HIDDEN;
  const low = !battery.charging && battery.percent <= 20;
  const warn = !battery.charging && battery.percent <= 35;
  return shown(
    `${battery.charging ? "⚡" : "bat "}${battery.percent}%`,
    low ? "danger" : warn ? "warning" : "neutral",
  );
}

export interface Usage {
  /** Provider-reported cost; null while no call reported one. */
  readonly usd: number | null;
  readonly tokens: number;
}
export const tokens = (n: number) =>
  n < 1000
    ? String(n)
    : n < 1e6
      ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`
      : `${(n / 1e6).toFixed(1)}M`;
export function costSegment(usage: Usage | undefined): Shown {
  if (!usage || usage.tokens === 0) return HIDDEN;
  const money = usage.usd === null ? "" : `$${usage.usd.toFixed(usage.usd < 10 ? 2 : 1)} · `;
  return shown(`${money}${tokens(usage.tokens)} tok`);
}

/** `anthropic/claude-sonnet-5-5-20261101` becomes `sonnet-5-5`. */
export function modelName(id: string | undefined): string {
  if (!id) return "";
  const short = (id.split("/").at(-1) ?? id)
    .replace(/-(latest|\d{8})$/u, "")
    .replace(/^claude-/u, "");
  return short.length > 20 ? `${short.slice(0, 19)}…` : short;
}
export const modelSegment = (id: string | undefined): Shown => shown(modelName(id));

export function loadSegment(load1: number, cpus: number): Shown {
  const per = load1 / Math.max(1, cpus);
  return shown(`load ${load1.toFixed(2)}`, per >= 2 ? "danger" : per >= 1 ? "warning" : "neutral");
}

export interface Versions {
  readonly node?: string;
  readonly python?: string;
}
export function versionsSegment(versions: Versions): Shown {
  const parts = [
    versions.node ? `node ${versions.node}` : "",
    versions.python ? `py ${versions.python}` : "",
  ].filter(Boolean);
  return shown(parts.join(" · "));
}

export type FocusState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly remainingMs: number; readonly end: number }
  | { readonly kind: "done" };
export function focusSegment(state: FocusState): Shown {
  if (state.kind === "idle") return HIDDEN;
  if (state.kind === "done") return shown("focus done", "success");
  return {
    ...shown(`focus ${Math.ceil(state.remainingMs / 60_000)}m`, "info"),
    template: `focus {left:${state.end}}`,
  };
}
