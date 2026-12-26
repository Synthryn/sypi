import type { SegmentRender } from "./segments.ts";

/** `1.2k`, `34k`, `1.5M`. */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

const mark = (n: number, glyph: string): string[] => (n > 0 ? [`${glyph}${n}`] : []);

/** The branch, the changed paths (`±n`, or `+staged ~unstaged ?untracked`), `↑n` unpushed and `↓n` unpulled commits; read on run, workspace and show events. */
export const gitSegment: SegmentRender = ({ readings: { git }, config }) => {
  if (git === undefined) return null;
  const { gitBranch, gitDetail } = config.statusline;
  const ascii = config.appearance.ascii;
  const changes =
    gitDetail === "count"
      ? mark(git.dirty, ascii ? "+" : "\u00b1")
      : gitDetail === "split"
        ? [...mark(git.staged, "+"), ...mark(git.unstaged, "~"), ...mark(git.untracked, "?")]
        : [];
  const parts = [
    ...(gitBranch ? [git.branch] : []),
    ...changes,
    ...mark(git.ahead, ascii ? "^" : "\u2191"),
    ...mark(git.behind, ascii ? "v" : "\u2193"),
  ];
  return parts.length === 0 ? null : { text: parts.join(" "), tone: "accent" };
};

/** `+N \u2212M` (`-` in ASCII): lines added and removed against HEAD, from the git probe; hidden when none or outside a repository. */
export const diffSegment: SegmentRender = ({ readings: { git }, config }) =>
  git === undefined || git.added + git.removed === 0
    ? null
    : {
        text: `+${git.added} ${config.appearance.ascii ? "-" : "\u2212"}${git.removed}`,
        tone: "neutral",
      };

/** What the open session cost, from the runtime's receipts; tokens alone where no provider reported dollars. */
export const costSegment: SegmentRender = ({ readings: { cost } }) => {
  if (cost === undefined) return null;
  if (cost.usd !== null)
    return {
      text: `${cost.estimated ? "~" : ""}$${cost.usd.toFixed(cost.usd < 10 ? 2 : 1)}`,
      tone: "neutral",
    };
  return cost.tokens === 0
    ? { text: "", tone: "neutral" }
    : { text: `${compact(cost.tokens)} tok`, tone: "neutral" };
};

/** One-minute load average; warns at one run-queue entry per core. */
export const loadSegment: SegmentRender = ({ readings: { load } }) => {
  if (load === undefined) return null;
  const per = load.load1 / Math.max(1, load.cpus);
  return {
    text: `load ${load.load1.toFixed(2)}`,
    tone: per >= 2 ? "danger" : per >= 1 ? "warning" : "neutral",
    refresh: "minute",
  };
};

/** Battery charge; hidden on a machine without one. */
export const batterySegment: SegmentRender = ({ readings: { battery }, config }) => {
  if (battery === undefined) return null;
  const draining = !battery.charging;
  const chargeMark = config.appearance.ascii ? "chg " : "\u26a1";
  return {
    text: `${battery.charging ? chargeMark : "bat "}${battery.percent}%`,
    tone:
      draining && battery.percent <= 20
        ? "danger"
        : draining && battery.percent <= 35
          ? "warning"
          : "neutral",
    refresh: "minute",
  };
};

/** Versions of the tools the workspace uses (`node 22.1 py 3.12`), read once. */
export const versionsSegment: SegmentRender = ({ readings: { versions } }) => {
  const parts = Object.entries(versions ?? {}).map(([name, version]) => `${name} ${version}`);
  return parts.length === 0 ? null : { text: parts.join(" "), tone: "neutral" };
};
