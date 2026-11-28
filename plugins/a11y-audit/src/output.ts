import type { Configuration } from "./config.ts";
import { summary, type Report } from "./report.ts";

/** The host's answer is capped at 16 KiB; stay well under. */
const BUDGET = 12_000;

export interface ToolOutput {
  status: string;
  text: string;
  url: string;
  title: string;
  total: number;
  counts: { critical: number; serious: number; moderate: number; minor: number };
  violations: {
    rule: string;
    impact: string;
    help: string;
    count: number;
    nodes: { selector: string; snippet: string; detail: string }[];
  }[];
}

export const refused = (text: string): ToolOutput => ({
  status: "refused",
  text: text.slice(0, 1200),
  url: "",
  title: "",
  total: 0,
  counts: { critical: 0, serious: 0, moderate: 0, minor: 0 },
  violations: [],
});

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

function build(report: Report, rules: number, nodes: number, note: string): ToolOutput {
  return {
    status: "audited",
    text: clip(`${summary(report)}${note}`, 1200),
    url: clip(report.url, 600),
    title: clip(report.title, 200),
    total: report.total,
    counts: { ...report.counts },
    violations: report.findings.slice(0, rules).map((finding) => ({
      rule: finding.id,
      impact: finding.impact,
      help: finding.help,
      count: finding.count,
      nodes: finding.nodes.slice(0, nodes).map((node) => ({
        selector: clip(node.selector, 240),
        snippet: clip(node.snippet, 300),
        detail: clip(node.detail, 160),
      })),
    })),
  };
}

/** The model's result: most severe first, fewer elements and then fewer rules until it fits the host's cap. */
export function toolOutput(report: Report, config: Configuration): ToolOutput {
  const failed =
    report.failed.length === 0 ? "" : ` These rules could not run: ${report.failed.join(", ")}.`;
  let rules = Math.min(config.toolRules, report.findings.length);
  let nodes = config.toolNodes;
  for (;;) {
    const shown = report.findings.slice(0, rules);
    const cut =
      shown.length < report.findings.length
        ? ` Only the ${shown.length} most severe of ${report.findings.length} rules are listed.`
        : "";
    const out = build(report, rules, nodes, `${cut}${failed}`);
    if (Buffer.byteLength(JSON.stringify(out)) <= BUDGET || (rules === 0 && nodes === 0))
      return out;
    if (nodes > 1) nodes -= 1;
    else if (rules > 1) rules -= 1;
    else if (nodes > 0) nodes = 0;
    else rules = 0;
  }
}
