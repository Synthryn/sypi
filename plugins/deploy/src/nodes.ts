export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    };
export type NodeKind = Node["kind"];

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): NodeKind[] {
  const kinds = new Set<NodeKind>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly table: boolean;
  readonly code: boolean;
}

export const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
export const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
export const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

/** At most 8 columns, 64 rows and 300 characters a cell. Without a table the rows are aligned text. */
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

export function codeNode(nodeId: string, body: string, drawn: Drawn): Node {
  return drawn.code
    ? { kind: "code", nodeId, language: "", text: body }
    : { kind: "text", nodeId, text: body };
}

export const input = (nodeId: string, label: string, value: string, maxBytes: number): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes,
});
export const choice = (
  nodeId: string,
  label: string,
  options: readonly { id: string; label: string }[],
  selectedId: string | null,
): Node => ({
  kind: "choice",
  nodeId,
  label,
  options: options.slice(0, 32).map((o) => ({ id: o.id, label: clip(o.label, 120) })),
  selectedId: options.slice(0, 32).some((o) => o.id === selectedId) ? selectedId : null,
});
