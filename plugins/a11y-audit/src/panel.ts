import { IMPACTS, type Impact } from "./catalog.ts";
import type { Configuration } from "./config.ts";
import { askMessage, summary, type Finding, type Report } from "./report.ts";

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] };

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly code: boolean;
}

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Node["kind"][] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

export interface PanelInput {
  readonly config: Configuration;
  readonly report: Report | undefined;
  readonly notice: string;
  readonly drawn: Drawn;
}

const TONE: Readonly<Record<Impact, Tone>> = {
  critical: "danger",
  serious: "warning",
  moderate: "info",
  minor: "neutral",
};
const TITLE: Readonly<Record<Impact, string>> = {
  critical: "Critical",
  serious: "Serious",
  moderate: "Moderate",
  minor: "Minor",
};
/** The host takes 128 nodes, 32 children per group and 64 KiB a frame; keep clear of all three. */
const MAX_NODES = 112;
const MAX_BYTES = 40_000;
const MAX_CHILDREN = 30;
/** A node id the host accepts is at most 256 bytes. */
const MAX_ID = 250;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const size = (node: Node): number =>
  1 + (node.kind === "group" ? node.children.reduce((sum, child) => sum + size(child), 0) : 0);

function violation(report: Report, finding: Finding, view: PanelInput): Node {
  const { config, drawn } = view;
  const id = `v:${finding.id}`;
  const children: Node[] = [
    {
      kind: "text",
      nodeId: `${id}:help`,
      text: `${finding.help} (WCAG ${finding.wcag})`,
    },
  ];
  finding.nodes.slice(0, config.panelNodes).forEach((node, at) => {
    children.push({
      kind: "text",
      nodeId: `${id}:n${at}`,
      text: node.detail === "" ? node.selector : `${node.selector}: ${node.detail}`,
    });
    if (config.panelSnippets)
      children.push(
        drawn.code
          ? { kind: "code", nodeId: `${id}:c${at}`, language: "html", text: node.snippet }
          : { kind: "text", nodeId: `${id}:c${at}`, text: node.snippet },
      );
  });
  const hidden = finding.count - Math.min(finding.nodes.length, config.panelNodes);
  if (hidden > 0)
    children.push({
      kind: "text",
      nodeId: `${id}:more`,
      text: `and ${plural(hidden, "more element")}`,
    });
  const ask = askMessage(report, finding);
  if (config.askAgent && Buffer.byteLength(`client:insert:${ask}`) <= MAX_ID)
    children.push({
      kind: "button",
      nodeId: `client:insert:${ask}`,
      label: "Ask the agent to fix",
    });
  return {
    kind: "group",
    nodeId: id,
    label: `${finding.id}: ${plural(finding.count, "element")}`,
    children,
  };
}

/**
 * Violations grouped by impact, worst first, within the host's node and byte budgets. A rule that does not
 * fit (or is past panelRules) is still named, with its count, in a line at the end of its impact group.
 */
function groups(report: Report, view: PanelInput, nodesLeft: number): Node[] {
  let nodes = nodesLeft;
  let bytes = 0;
  let shown = 0;
  const out: Node[] = [];
  for (const impact of IMPACTS) {
    const children: Node[] = [];
    const rest: Finding[] = [];
    for (const finding of report.findings.filter((item) => item.impact === impact)) {
      const node = violation(report, finding, view);
      const cost = size(node);
      const encoded = Buffer.byteLength(JSON.stringify(node));
      if (
        shown >= view.config.panelRules ||
        children.length >= MAX_CHILDREN ||
        nodes < cost ||
        bytes + encoded > MAX_BYTES
      ) {
        rest.push(finding);
        continue;
      }
      nodes -= cost;
      bytes += encoded;
      shown += 1;
      children.push(node);
    }
    if (rest.length > 0)
      children.push({
        kind: "text",
        nodeId: `also:${impact}`,
        text: `Also: ${rest.map((finding) => `${finding.id} (${finding.count})`).join(", ")}`.slice(
          0,
          1000,
        ),
      });
    if (children.length > 0)
      out.push({
        kind: "group",
        nodeId: `impact:${impact}`,
        label: `${TITLE[impact]}: ${plural(report.counts[impact], "element")}`,
        children,
      });
  }
  return out;
}

export function panelChildren(view: PanelInput): Node[] {
  const { report, drawn } = view;
  const out: Node[] = [];
  if (report === undefined) {
    out.push({ kind: "text", nodeId: "status", text: "Nothing audited yet." });
  } else if (drawn.badges) {
    out.push({
      kind: "badges",
      nodeId: "status",
      items:
        report.total === 0
          ? [{ label: "No violations", tone: "success" }]
          : IMPACTS.filter((impact) => report.counts[impact] > 0).map((impact) => ({
              label: `${report.counts[impact]} ${impact}`,
              tone: TONE[impact],
            })),
    });
  } else out.push({ kind: "text", nodeId: "status", text: summary(report) });
  if (view.notice !== "") out.push({ kind: "text", nodeId: "notice", text: view.notice });
  if (report !== undefined)
    out.push({
      kind: "text",
      nodeId: "page",
      text: `${report.title === "" ? report.label : `${report.title} - ${report.label}`}: ${plural(report.elements, "element")} examined, ${report.checked - report.failed.length} rules`,
    });
  out.push(
    {
      kind: "input",
      nodeId: "target",
      label: `Page to audit: an address or an html file (blank for ${view.config.defaultUrl})`,
      value: "",
      maxBytes: 1024,
    },
    { kind: "button", nodeId: "audit", label: report === undefined ? "Audit" : "Audit again" },
  );
  if (report === undefined) return out;
  // Two nodes an impact group (the group and its "Also" line) and one for the list of rules that did not run.
  out.push(...groups(report, view, MAX_NODES - out.length - 2 * IMPACTS.length - 1));
  if (report.failed.length > 0)
    out.push({
      kind: "text",
      nodeId: "failed",
      text: `Could not run on this page: ${report.failed.join(", ")}`,
    });
  return out;
}
