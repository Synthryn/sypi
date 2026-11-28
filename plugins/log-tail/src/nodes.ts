export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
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
  | { kind: "code"; nodeId: string; language: string; text: string };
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
}
export const everything: Drawn = { badges: true, table: true, code: true };

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

/** At most 8 columns, 64 rows and 1000 bytes a cell, which is what the host takes. */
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

export const codeNode = (nodeId: string, language: string, text: string, drawn: Drawn): Node =>
  drawn.code ? { kind: "code", nodeId, language, text } : { kind: "text", nodeId, text };

/** Node ids are limited to 256 bytes; a button that cannot be named is left out. */
export const ID_BYTES = 240;
export const intent = (verb: "insert" | "copy", text: string, label: string): Node[] => {
  const nodeId = `client:${verb}:${text}`;
  return Buffer.byteLength(nodeId) > ID_BYTES ? [] : [{ kind: "button", nodeId, label }];
};

/** A text node that holds a long text for a `client:` button; it is not drawn. */
export const payload = (id: string, text: string): Node => ({
  kind: "text",
  nodeId: `payload:${id}`,
  text,
});
