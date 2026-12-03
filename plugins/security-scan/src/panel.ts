import { SEVERITIES } from "./config.ts";
import { countsLine, type Report } from "./report.ts";
import type { Finding } from "./scan.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** Findings drawn in the panel; a host frame is 65536 bytes. */
const MAX_PANEL = 40;

const finding = (f: Finding, id: string): Node => ({
  kind: "group",
  nodeId: id,
  label: `${f.path}:${f.line}  ${f.title}`,
  children: [
    { kind: "text", nodeId: `${id}:code`, text: f.snippet },
    { kind: "text", nodeId: `${id}:fix`, text: `Fix: ${f.fix}` },
  ],
});

/** The /security panel: the headline, the recheck line of the previous scan (every status, `unchecked` too) when it was rechecked, one group per severity holding each finding, and a rescan button. */
export function panelChildren(report: Report, notice: string, validation = ""): Node[] {
  const shown = report.findings.slice(0, MAX_PANEL);
  const groups: Node[] = SEVERITIES.flatMap((severity): Node[] => {
    const rows = shown.filter((f) => f.severity === severity);
    return rows.length === 0
      ? []
      : [
          {
            kind: "group",
            nodeId: `severity:${severity}`,
            label: `${severity} (${report.counts[severity]})`,
            children: rows.map((f, at) => finding(f, `f:${severity}:${at}`)),
          },
        ];
  });
  return [
    ...(notice === "" ? [] : [{ kind: "text" as const, nodeId: "notice", text: notice }]),
    {
      kind: "text",
      nodeId: "summary",
      text: `${countsLine(report.counts)}  ·  ${report.scannedFiles} files scanned${report.truncated ? " (file limit reached)" : ""}`,
    },
    ...(validation === ""
      ? []
      : [{ kind: "text" as const, nodeId: "validation", text: validation }]),
    ...groups,
    ...(report.findings.length > shown.length
      ? [
          {
            kind: "text" as const,
            nodeId: "more",
            text: `${report.findings.length - shown.length} more findings; ask the model to run security.scan for the full list.`,
          },
        ]
      : []),
    {
      kind: "text" as const,
      nodeId: "advisories",
      text: "Dependency advisories are not checked here: run /vulns (dep-updates) for known-vulnerable packages.",
    },
    { kind: "button", nodeId: "rescan", label: "Scan again" },
  ];
}

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "group")[] {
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
