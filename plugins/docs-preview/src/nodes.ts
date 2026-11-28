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
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "image"; nodeId: string; path: string; alt: string }
  | { kind: "progress"; nodeId: string; label: string; value: number; max: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };
export type NodeKind = Node["kind"];

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly table: boolean;
  readonly code: boolean;
  readonly image: boolean;
  readonly progress: boolean;
}
export const everything: Drawn = {
  badges: true,
  table: true,
  code: true,
  image: true,
  progress: true,
};
export const OPTIONAL: readonly NodeKind[] = ["badges", "table", "code", "image", "progress"];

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

export const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;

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

/** The host takes a table of at most 16 KiB; leave room for the rest of the node. */
const TABLE_BYTES = 15_000;

/** A table (or, where the client draws none, aligned text) and how many of the rows fit: at most 8 columns, 64 rows, `cell` characters a cell and 16 KiB. */
export function tableNode(
  nodeId: string,
  columns: readonly { label: string; align: "left" | "right" | "center" }[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
  cell = 120,
): { node: Node; shown: number } {
  const head = columns
    .slice(0, 8)
    .map((column) => ({ ...column, label: clip(column.label || " ", 100) }));
  const body = rows.slice(0, 64).map((row) => head.map((_, at) => clip(row[at] ?? "", cell)));
  const draw = (kept: number): Node => {
    const part = body.slice(0, kept);
    if (drawn.table) return { kind: "table", nodeId, columns: head, rows: part };
    const widths = head.map((column, at) =>
      Math.min(40, Math.max(column.label.length, ...part.map((row) => (row[at] ?? "").length))),
    );
    const line = (cells: readonly string[]) =>
      cells
        .map((value, at) => clip(value, widths[at] ?? 0).padEnd(widths[at] ?? 0))
        .join("  ")
        .trimEnd();
    return {
      kind: "text",
      nodeId,
      text: [line(head.map((column) => column.label)), ...part.map(line)].join("\n"),
    };
  };
  let kept = body.length;
  while (kept > 1 && Buffer.byteLength(JSON.stringify(draw(kept))) > TABLE_BYTES) kept--;
  return { node: draw(kept), shown: kept };
}
