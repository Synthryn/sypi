import { SEVERITIES, type Severity } from "./config.ts";
import type { Finding } from "./findings.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface Entry {
  readonly finding: Finding;
  state: "open" | "applied" | "dismissed";
  /** The code around the finding, once opened. */
  context?: string | undefined;
}

export interface View {
  readonly status: string;
  readonly source: string;
  readonly entries: readonly Entry[];
  readonly unreviewed: readonly string[];
}

/** Bytes of one delivery the panel stays under (a host frame is 65536). */
const BUDGET = 56_000;
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const title = (severity: Severity) => `${severity[0]?.toUpperCase()}${severity.slice(1)}`;
const clipWithCutNote = (body: string, limit: number) =>
  body.length > limit ? `${body.slice(0, limit)}\n… (cut)` : body;

const side = (mark: string, body: string) =>
  body
    .replace(/\n$/u, "")
    .split("\n")
    .map((line) => `${mark} ${line}`);

/** A patch as removed then added lines. */
const patchText = (old: string, replacement: string): string =>
  [...side("-", old), ...side("+", replacement)].join("\n");

/** "3 findings: 1 critical, 2 medium" over the findings not dismissed. */
export function summary(entries: readonly Entry[]): string {
  const live = entries.filter((entry) => entry.state !== "dismissed");
  if (live.length === 0)
    return entries.length === 0 ? "No findings." : "No findings left: all were dismissed.";
  const parts = SEVERITIES.map((severity) => ({
    severity,
    count: live.filter((entry) => entry.finding.severity === severity).length,
  }))
    .filter((part) => part.count > 0)
    .map((part) => `${part.count} ${part.severity}`);
  const applied = live.filter((entry) => entry.state === "applied").length;
  return `${live.length} finding${live.length === 1 ? "" : "s"}: ${parts.join(", ")}${applied > 0 ? ` (${applied} applied)` : ""}.`;
}

function findingNode(entry: Entry, limit: number): Node {
  const { finding, state } = entry;
  const id = finding.id;
  return {
    kind: "group",
    nodeId: `finding:${id}`,
    label: `${finding.file}:${finding.line}  ${finding.title}${state === "applied" ? "  (applied)" : ""}`,
    children: [
      text(`why:${id}`, `[${finding.category}] ${clipWithCutNote(finding.explanation, limit)}`),
      ...(finding.suggestion
        ? [
            text(
              `patch:${id}`,
              clipWithCutNote(patchText(finding.suggestion.old, finding.suggestion.new), limit),
            ),
          ]
        : []),
      ...(entry.context === undefined
        ? []
        : [text(`code:${id}`, clipWithCutNote(entry.context, limit))]),
      button(`open:${id}`, entry.context === undefined ? "Open" : "Hide code"),
      ...(finding.suggestion && state === "open"
        ? [button(`apply:${id}`, "Apply suggestion")]
        : []),
      button(`dismiss:${id}`, "Dismiss"),
    ],
  };
}

function build(view: View, limit: number, shown: number): Node[] {
  const live = view.entries.filter((entry) => entry.state !== "dismissed").slice(0, shown);
  const groups = SEVERITIES.flatMap((severity): Node[] => {
    const mine = live.filter((entry) => entry.finding.severity === severity);
    return mine.length === 0
      ? []
      : [
          {
            kind: "group",
            nodeId: `severity:${severity}`,
            label: `${title(severity)} (${mine.length})`,
            children: mine.map((entry) => findingNode(entry, limit)),
          },
        ];
  });
  const hidden = view.entries.filter((entry) => entry.state !== "dismissed").length - live.length;
  return [
    text("status", view.status),
    text("summary", `${view.source}: ${summary(view.entries)}`),
    ...groups,
    ...(hidden > 0 ? [text("more", `${hidden} more findings do not fit this panel.`)] : []),
    ...(view.unreviewed.length > 0
      ? [
          text(
            "unreviewed",
            `Not reviewed: ${view.unreviewed.slice(0, 8).join(", ")}${view.unreviewed.length > 8 ? ", …" : ""}.`,
          ),
        ]
      : []),
  ];
}

/** The review panel; text shrinks, then findings drop, until the delivery fits one host frame. */
export function panelChildren(view: View): Node[] {
  let limit = 1500;
  let shown = view.entries.length;
  let nodes = build(view, limit, shown);
  while (Buffer.byteLength(JSON.stringify(nodes)) > BUDGET && (limit > 100 || shown > 1)) {
    if (limit > 100) limit = Math.floor(limit / 2);
    else shown = Math.ceil(shown / 2);
    nodes = build(view, limit, shown);
  }
  return nodes;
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
