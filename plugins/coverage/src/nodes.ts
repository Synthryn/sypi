export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; selected?: boolean }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "progress"; nodeId: string; label: string; value: number; max: number };
export type NodeKind = Node["kind"];

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): NodeKind[] {
  const kinds = new Set<NodeKind>(["group"]);
  const walk = (node: Node) => {
    kinds.add(node.kind);
    if (node.kind === "group") node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...kinds];
}

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly table: boolean;
  readonly code: boolean;
  readonly progress: boolean;
}
export const everything: Drawn = { badges: true, table: true, code: true, progress: true };

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

export const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
export const button = (nodeId: string, label: string, selected?: boolean): Node => ({
  kind: "button",
  nodeId,
  label,
  ...(selected === undefined ? {} : { selected }),
});
export const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});

/** At most 8 columns, 64 rows and 200 characters a cell; plain aligned text when the client draws no tables. */
export function tableNode(
  nodeId: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
): Node {
  const head = columns.slice(0, 8);
  const body = rows.slice(0, 64).map((row) => head.map((_, at) => clip(row[at] ?? "", 200)));
  if (drawn.table)
    return {
      kind: "table",
      nodeId,
      columns: head.map((label, at) => ({
        label,
        align: at === 0 ? ("left" as const) : ("right" as const),
      })),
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
  return { kind: "text", nodeId, text: [line(head), ...body.map(line)].join("\n") };
}

export function badgesNode(
  nodeId: string,
  items: { label: string; tone: Tone }[],
  drawn: Drawn,
): Node {
  return drawn.badges
    ? { kind: "badges", nodeId, items }
    : { kind: "text", nodeId, text: items.map((item) => item.label).join("  ·  ") };
}

export const codeNode = (nodeId: string, language: string, body: string, drawn: Drawn): Node =>
  drawn.code
    ? { kind: "code", nodeId, language, text: body }
    : { kind: "text", nodeId, text: body };

/** A bar of `value` out of `max` (integers); plain text when the client draws no bars. */
export function progressNode(
  nodeId: string,
  label: string,
  value: number,
  max: number,
  drawn: Drawn,
): Node {
  return drawn.progress
    ? { kind: "progress", nodeId, label: clip(label, 120), value, max: Math.max(1, max) }
    : { kind: "text", nodeId, text: label };
}
