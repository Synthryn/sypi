import type { SegmentRender } from "./segments.ts";

/** `1.2k`, `34k`, `1.5M`. */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

/** The branch, `±n` changed paths, `↑n` unpushed and `↓n` unpulled commits; read on run, workspace and show events. */
export const gitSegment: SegmentRender = ({ readings: { git }, config }) => {
  if (git === undefined) return null;
  const ascii = config.appearance.ascii;
  const parts = [
    `${ascii ? "git" : "\u2387"} ${git.branch}`,
    ...(git.dirty > 0 ? [`${ascii ? "~" : "\u00b1"}${git.dirty}`] : []),
    ...(git.ahead > 0 ? [`${ascii ? "^" : "\u2191"}${git.ahead}`] : []),
    ...(git.behind > 0 ? [`${ascii ? "v" : "\u2193"}${git.behind}`] : []),
  ];
  return { text: parts.join(" "), tone: git.dirty > 0 ? "warning" : "neutral" };
};

/** What the open session cost, from the runtime's receipts; tokens alone where no provider reported dollars. */
export const costSegment: SegmentRender = ({ readings: { cost }, config }) => {
  if (cost === undefined) return null;
  const money = cost.usd === null ? "" : `$${cost.usd.toFixed(cost.usd < 10 ? 2 : 1)}`;
  const tokens =
    cost.tokens === 0
      ? ""
      : cost.usd === null
        ? `${compact(cost.tokens)} tok`
        : compact(cost.tokens);
  const joiner = config.appearance.ascii ? " | " : " \u00b7 ";
  return { text: [money, tokens].filter((part) => part !== "").join(joiner), tone: "neutral" };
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
