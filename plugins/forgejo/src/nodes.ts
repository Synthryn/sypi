import type { Tone } from "./config.ts";

export type { Tone };
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "diff"; nodeId: string; label: string; text: string }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    };
export type NodeKind = Node["kind"];

/** The node kinds a tree uses; the host requires a published view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): NodeKind[] {
  const kinds = new Set<NodeKind>(["group"]);
  const walk = (node: Node) => {
    kinds.add(node.kind);
    if (node.kind === "group") node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...kinds];
}

/** Which of the optional node kinds the client draws; the others become plain text or buttons. */
export interface Drawn {
  readonly badges: boolean;
  readonly table: boolean;
  readonly code: boolean;
  readonly diff: boolean;
  readonly choice: boolean;
}
export const everything: Drawn = {
  badges: true,
  table: true,
  code: true,
  diff: true,
  choice: true,
};

export const clip = (value: string, limit: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};
export const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
export const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
export const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clip(label, 200),
  children,
});

/** At most 8 columns, 64 rows and 300 characters a cell; plain aligned text when no table is drawn. */
export function tableNode(
  nodeId: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
): Node {
  const head = columns.slice(0, 8);
  const body = rows.slice(0, 64).map((row) => head.map((_, at) => clip(row[at] ?? "", 300)));
  if (drawn.table)
    return {
      kind: "table",
      nodeId,
      columns: head.map((label) => ({ label, align: "left" as const })),
      rows: body,
    };
  const widths = head.map((label, at) =>
    Math.min(40, Math.max(label.length, ...body.map((row) => (row[at] ?? "").length))),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, at) => clip(cell, widths[at] ?? 0).padEnd(widths[at] ?? 0))
      .join("  ")
      .trimEnd();
  return text(nodeId, [line(head), ...body.map(line)].join("\n"));
}

export function badgesNode(
  nodeId: string,
  items: { label: string; tone: Tone }[],
  drawn: Drawn,
): Node {
  return drawn.badges
    ? { kind: "badges", nodeId, items }
    : text(nodeId, items.map((item) => item.label).join("  ·  "));
}

export const codeNode = (nodeId: string, language: string, body: string, drawn: Drawn): Node =>
  drawn.code ? { kind: "code", nodeId, language, text: body } : text(nodeId, body);

export const diffNode = (nodeId: string, label: string, body: string, drawn: Drawn): Node =>
  drawn.diff
    ? { kind: "diff", nodeId, label: clip(label, 200), text: body }
    : group(nodeId, label, [text(`${nodeId}-text`, body)]);

/** A segmented choice; without the node kind, one button per option whose id the action decodes. */
export function choiceNode(
  nodeId: string,
  label: string,
  options: readonly { id: string; label: string }[],
  selected: string,
  drawn: Drawn,
): Node {
  if (drawn.choice)
    return { kind: "choice", nodeId, label, options: [...options], selectedId: selected };
  return group(
    nodeId,
    label,
    options.map((option) =>
      button(
        `pick:${nodeId}:${option.id}`,
        option.id === selected ? `● ${option.label}` : option.label,
      ),
    ),
  );
}

/** Keeps a tree inside what one host frame takes: halves the longest diff or code text until it fits. */
export function bounded(nodes: Node[], limit: number): Node[] {
  const texts: Extract<Node, { kind: "diff" | "code" }>[] = [];
  const walk = (node: Node) => {
    if (node.kind === "diff" || node.kind === "code") texts.push(node);
    else if (node.kind === "group") node.children.forEach(walk);
  };
  nodes.forEach(walk);
  while (Buffer.byteLength(JSON.stringify(nodes)) > limit) {
    const longest = texts.toSorted((a, b) => b.text.length - a.text.length)[0];
    if (!longest || longest.text.length <= 200) break;
    longest.text = `${longest.text.slice(0, Math.floor(longest.text.length / 2))}\n…`;
  }
  return nodes;
}
