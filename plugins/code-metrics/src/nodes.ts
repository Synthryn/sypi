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
  | { kind: "image"; nodeId: string; path: string; alt: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };
export type NodeKind = Node["kind"];

/** Which of the optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly image: boolean;
  readonly table: boolean;
}
export const everything: Drawn = { badges: true, image: true, table: true };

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

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

/** At most 8 columns, 64 rows and 300 characters a cell, which the host takes. */
export function tableNode(
  nodeId: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
  /** Columns drawn right-aligned (counts). */
  right: readonly number[] = [],
): Node {
  const head = columns.slice(0, 8);
  const body = rows.slice(0, 64).map((row) => head.map((_, at) => clip(row[at] ?? "", 300)));
  if (drawn.table)
    return {
      kind: "table",
      nodeId,
      columns: head.map((label, at) => ({
        label,
        align: right.includes(at) ? ("right" as const) : ("left" as const),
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

/** A node id is at most 256 bytes. */
const ID_BYTES = 250;

/** A button id that runs a client verb on `value`; a value too long for a node id is cut. */
export function clientId(verb: "insert" | "copy" | "edit", value: string): string {
  let kept = value;
  while (Buffer.byteLength(`client:${verb}:${kept}`) > ID_BYTES) kept = kept.slice(0, -10);
  return `client:${verb}:${kept}`;
}
