export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | {
      kind: "input";
      nodeId: string;
      label: string;
      value: string;
      maxBytes: number;
      multiline?: true;
      rows?: number;
    }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "diff"; nodeId: string; label: string; text: string }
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
  readonly diff: boolean;
}

export const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
export const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
export const input = (
  nodeId: string,
  label: string,
  value: string,
  maxBytes: number,
  rows?: number,
): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes,
  ...(rows === undefined ? {} : { multiline: true as const, rows }),
});

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

/** At most 8 columns, 64 rows and 300 characters a cell. Without a table the rows are aligned text. */
export function tableNode(
  nodeId: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
  right: readonly number[] = [],
): Node {
  const head = columns.slice(0, 8);
  const body = rows.slice(0, 64).map((row) => head.map((_, at) => clip(row[at] ?? "", 300)));
  if (drawn.table) {
    const table = {
      kind: "table" as const,
      nodeId,
      // The host refuses an empty column label.
      columns: head.map((label, at) => ({
        label: label === "" ? " " : label,
        align: right.includes(at) ? ("right" as const) : ("left" as const),
      })),
      rows: body,
    };
    // The host refuses a table over 16 KiB (and with it the whole view): keep the first rows.
    while (table.rows.length > 1 && JSON.stringify(table).length > 15000) table.rows.pop();
    return table;
  }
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

export function diffNode(nodeId: string, label: string, body: string, drawn: Drawn): Node {
  return drawn.diff
    ? { kind: "diff", nodeId, label, text: body }
    : { kind: "text", nodeId, text: `${label}\n${body}` };
}
