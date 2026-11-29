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
  | { kind: "code"; nodeId: string; language: string; text: string }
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
    };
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

export const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
export const oneLine = (value: string, limit: number) =>
  clip(value.replaceAll(/\s+/gu, " ").trim(), limit);

export const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
export const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
export const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
export const input = (
  nodeId: string,
  label: string,
  value: string,
  maxBytes = 1024,
  rows?: number,
): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes: Math.max(maxBytes, Buffer.byteLength(value)),
  ...(rows === undefined ? {} : { multiline: true as const, rows }),
});
export const choice = (
  nodeId: string,
  label: string,
  options: { id: string; label: string }[],
  selectedId: string | null,
): Node => ({
  kind: "choice",
  nodeId,
  label,
  options: options.slice(0, 32),
  selectedId: options.some((option) => option.id === selectedId) ? selectedId : null,
});

/** The host takes a table of at most 8 columns, 64 rows and 16 KiB in all: cells are cut until it fits. */
function fitted(head: readonly string[], rows: readonly (readonly string[])[], cell: number) {
  const bytes = (body: string[][]) => Buffer.byteLength(JSON.stringify([head, body]));
  let limit = cell;
  let body = rows.slice(0, 64).map((row) => head.map((_, at) => oneLine(row[at] ?? "", limit)));
  while (bytes(body) > 15000 && limit > 8) {
    limit = Math.floor(limit / 2);
    body = body.map((row) => row.map((value) => clip(value, limit)));
  }
  while (bytes(body) > 15000 && body.length > 1) body.pop();
  return body;
}

export function tableNode(
  nodeId: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
  cell = 120,
): Node {
  const head = columns.slice(0, 8);
  const body = fitted(head, rows, cell);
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
      .map((value, at) => clip(value, widths[at] ?? 0).padEnd(widths[at] ?? 0))
      .join("  ")
      .trimEnd();
  return { kind: "text", nodeId, text: [line(head), ...body.map(line)].join("\n") };
}

export function badgesNode(
  nodeId: string,
  items: { label: string; tone: Tone }[],
  drawn: Drawn,
): Node {
  const shown = items.slice(0, 32).map((item) => ({ ...item, label: clip(item.label, 120) }));
  return drawn.badges
    ? { kind: "badges", nodeId, items: shown }
    : { kind: "text", nodeId, text: shown.map((item) => item.label).join("  ·  ") };
}

export const codeNode = (nodeId: string, language: string, body: string, drawn: Drawn): Node =>
  drawn.code
    ? { kind: "code", nodeId, language, text: body }
    : { kind: "text", nodeId, text: body };
