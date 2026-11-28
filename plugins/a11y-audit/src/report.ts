import { CATALOG, IMPACTS, INFO, rank, type Impact } from "./catalog.ts";
import type { Configuration } from "./config.ts";

export interface Found {
  readonly selector: string;
  readonly snippet: string;
  readonly detail: string;
}
export interface Finding {
  readonly id: string;
  readonly impact: Impact;
  readonly wcag: string;
  readonly help: string;
  /** Elements that break the rule; `nodes` lists the first of them. */
  readonly count: number;
  readonly nodes: readonly Found[];
}
export interface Report {
  /** What was audited, as the person named it. */
  readonly label: string;
  /** The address the browser ended up on. */
  readonly url: string;
  readonly title: string;
  readonly elements: number;
  readonly findings: readonly Finding[];
  /** Rules that could not run on this page. */
  readonly failed: readonly string[];
  readonly checked: number;
  /** Violating elements per impact. */
  readonly counts: Readonly<Record<Impact, number>>;
  readonly total: number;
}

const text = (value: unknown, max: number) =>
  (typeof value === "string" ? value : "").replace(/\p{Cc}/gu, " ").slice(0, max);
const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? Math.min(value, 1_000_000)
    : 0;

/** The page is untrusted: keep only known rules, and bounded text. */
export function parseReport(
  raw: string,
  label: string,
  checked: number,
  config: Configuration,
): Report {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error("The page code returned something that is not JSON.");
  }
  const rules = (
    typeof data["rules"] === "object" && data["rules"] !== null ? data["rules"] : {}
  ) as Record<string, { count?: unknown; nodes?: unknown }>;
  const findings: Finding[] = [];
  for (const info of CATALOG) {
    const entry = rules[info.id];
    if (entry === undefined || entry === null || config.disabledRules.includes(info.id)) continue;
    if (rank(info.impact) > rank(config.minImpact)) continue;
    const nodes = (Array.isArray(entry.nodes) ? entry.nodes : [])
      .slice(0, config.nodesPerRule)
      .map((node: Record<string, unknown>) => ({
        selector: text(node["selector"], 400),
        snippet: text(node["snippet"], config.snippetChars + 1),
        detail: text(node["detail"], 200),
      }));
    findings.push({
      id: info.id,
      impact: info.impact,
      wcag: info.wcag,
      help: info.help,
      count: Math.max(count(entry.count), nodes.length),
      nodes,
    });
  }
  findings.sort(
    (a, b) => rank(a.impact) - rank(b.impact) || b.count - a.count || a.id.localeCompare(b.id),
  );
  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  for (const finding of findings) counts[finding.impact] += finding.count;
  const failed = (Array.isArray(data["failed"]) ? data["failed"] : []).filter(
    (id): id is string => typeof id === "string" && INFO.has(id),
  );
  return {
    label,
    url: text(data["href"], 600),
    title: text(data["title"], 200),
    elements: count(data["elements"]),
    findings,
    failed,
    checked,
    counts,
    total: IMPACTS.reduce((sum, impact) => sum + counts[impact], 0),
  };
}

/** A sentence about how the audit went. */
export function summary(report: Report): string {
  if (report.total === 0)
    return `No violations found by the ${report.checked - report.failed.length} automated rules on ${report.label}. Automated rules catch only part of the problems: keyboard use and a screen reader still need a person.`;
  const parts = IMPACTS.filter((impact) => report.counts[impact] > 0).map(
    (impact) => `${report.counts[impact]} ${impact}`,
  );
  return `${report.total} elements break ${report.findings.length} rules on ${report.label}: ${parts.join(", ")}.`;
}

/** A short message that asks the agent to fix one rule's violations; fits a button's node id. */
export function askMessage(report: Report, finding: Finding): string {
  const first = finding.nodes[0]?.selector ?? "";
  const make = (selector: string) =>
    `Fix the ${finding.id} accessibility violations on ${report.label}${selector === "" ? "" : ` (first: ${selector})`}, then run a11y.audit again to confirm.`;
  for (const candidate of [first, ""]) {
    const message = make(candidate);
    if (Buffer.byteLength(`client:insert:${message}`) <= 250) return message;
  }
  return `Fix the ${finding.id} accessibility violations, then run a11y.audit again.`;
}
