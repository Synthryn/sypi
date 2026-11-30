import { clip } from "./card.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; selected?: boolean }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "input" | "group")[] {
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

export interface TableRow {
  readonly name: string;
  readonly kind: string;
  readonly rows: number | undefined;
}
/** Rows as aligned text, one line per row under a header; columns are as wide as their widest cell up to `width`. */
export interface Grid {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}
export interface View {
  readonly notice: string;
  readonly connections: readonly { id: string; label: string; selected: boolean }[];
  /** The connection's tables, or why they are not shown. */
  readonly tables: readonly TableRow[];
  readonly hiddenTables: number;
  readonly tablesNote: string;
  readonly table:
    | { readonly name: string; readonly facts: string; readonly preview: Grid }
    | undefined;
  readonly sql: string;
  readonly result:
    | {
        readonly grid: Grid;
        readonly head: string;
        readonly first: boolean;
        readonly more: boolean;
      }
    | undefined;
}

export function render(grid: Grid, width: number): string {
  const widths = grid.columns.map((name, at) =>
    Math.min(width, Math.max(name.length, ...grid.rows.map((row) => (row[at] ?? "").length))),
  );
  const row = (cells: readonly string[]) =>
    cells
      .map((cell, at) => clip(cell, widths[at] ?? width).padEnd(widths[at] ?? 0))
      .join("  ")
      .trimEnd();
  return [
    row(grid.columns),
    widths.map((w) => "─".repeat(w)).join("  "),
    ...grid.rows.map(row),
  ].join("\n");
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string, selected?: boolean): Node => ({
  kind: "button",
  nodeId,
  label,
  ...(selected === undefined ? {} : { selected }),
});

export const GRID_WIDTH = 32;

export function panelChildren(view: View): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", clip(view.notice, 600)));
  if (view.connections.length > 1)
    out.push({
      kind: "group",
      nodeId: "connections",
      label: "Connections",
      children: view.connections.map((entry) =>
        button(`use:${entry.id}`, entry.label, entry.selected),
      ),
    });
  if (view.tablesNote !== "") out.push(text("tables-note", view.tablesNote));
  else
    out.push({
      kind: "group",
      nodeId: "tables",
      label: `Tables (${view.tables.length + view.hiddenTables})`,
      children: [
        ...view.tables.map((entry, at) =>
          button(
            `table:${at}`,
            `${entry.name}  ·  ${entry.kind}${entry.rows === undefined ? "" : `  ·  ~${entry.rows} rows`}`,
          ),
        ),
        ...(view.hiddenTables > 0
          ? [
              text(
                "tables-more",
                `… ${view.hiddenTables} more: raise tablesShown in the package settings, or query information_schema.`,
              ),
            ]
          : []),
      ],
    });
  if (view.table)
    out.push({
      kind: "group",
      nodeId: "table",
      label: view.table.name,
      children: [
        text("table-facts", view.table.facts),
        text("table-preview", render(view.table.preview, GRID_WIDTH)),
      ],
    });
  out.push({
    kind: "input",
    nodeId: "sql",
    label: "Read-only query (Enter runs it)",
    value: view.sql,
    maxBytes: 2000,
  });
  if (view.result)
    out.push({
      kind: "group",
      nodeId: "result",
      label: view.result.head,
      children: [
        text("result-rows", render(view.result.grid, GRID_WIDTH)),
        ...(view.result.first ? [] : [button("page:prev", "Previous rows")]),
        ...(view.result.more ? [button("page:next", "Next rows")] : []),
      ],
    });
  out.push(button("refresh", "Refresh"));
  return out;
}
