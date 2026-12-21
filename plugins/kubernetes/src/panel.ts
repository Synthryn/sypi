import type { Configuration } from "./config.ts";
import { KINDS, type Kind, type Table } from "./tables.ts";
import { clip } from "@synthryn/sypi/sdk/host";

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
  | { kind: "table"; nodeId: string; columns: { label: string; align: "left" }[]; rows: string[][] }
  | { kind: "diff"; nodeId: string; label: string; text: string }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Node["kind"][] {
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

export const ALL_NAMESPACES = "*";
/** A choice holds at most 32 options. */
const OPTIONS = 32;
/** A table holds at most 16 KiB in all. */
const TABLE_BYTES = 15_000;

export interface View {
  readonly notice: string;
  readonly context: string;
  readonly protected: boolean;
  /** The namespace shown, or "" for the context's default. */
  readonly namespace: string;
  readonly allNamespaces: boolean;
  readonly pinnedContext: boolean;
  readonly pinnedNamespace: boolean;
  readonly contexts: readonly string[];
  readonly namespaces: readonly string[];
  readonly kind: Kind;
  readonly grid: Table | undefined;
  readonly detail: { readonly title: string; readonly text: string } | undefined;
  readonly diff: { readonly path: string; readonly text: string } | undefined;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });

/** The rows that fit a table's byte budget, and how many were left out. */
function fitted(grid: Table, config: Configuration): { rows: string[][]; hidden: number } {
  const rows: string[][] = [];
  let used = JSON.stringify(grid.columns).length;
  for (const row of grid.rows.slice(0, config.panelRows)) {
    const cells = row.map((cell) => clip(cell.replaceAll(/[\r\n\t]+/gu, " "), config.cellChars));
    used += JSON.stringify(cells).length;
    if (used > TABLE_BYTES) break;
    rows.push(cells);
  }
  return { rows, hidden: grid.rows.length - rows.length };
}

const choice = (
  nodeId: string,
  label: string,
  options: readonly { id: string; label: string }[],
  selectedId: string | null,
): Node => ({
  kind: "choice",
  nodeId,
  label,
  options: options
    .slice(0, OPTIONS)
    .map((option) => ({ id: option.id, label: clip(option.label, 120) })),
  selectedId: options.slice(0, OPTIONS).some((option) => option.id === selectedId)
    ? selectedId
    : null,
});

export function panelChildren(view: View, config: Configuration): Node[] {
  const out: Node[] = [
    {
      kind: "badges",
      nodeId: "where",
      items: [
        { label: view.context, tone: view.protected ? "danger" : "info" },
        {
          label: view.allNamespaces ? "all namespaces" : view.namespace || "default namespace",
          tone: "neutral",
        },
        ...(view.protected ? [{ label: "protected", tone: "danger" as const }] : []),
        ...(view.pinnedContext || view.pinnedNamespace
          ? [{ label: "pinned by settings", tone: "neutral" as const }]
          : []),
      ],
    },
  ];
  if (view.notice !== "") out.push(text("notice", clip(view.notice, 600)));
  if (view.detail)
    out.push({
      kind: "group",
      nodeId: "detail",
      label: view.detail.title,
      children: [{ kind: "code", nodeId: "detail-text", language: "", text: view.detail.text }],
    });
  if (view.diff)
    out.push(
      view.diff.text === ""
        ? text("diff-none", `${view.diff.path}: the cluster already matches this manifest.`)
        : { kind: "diff", nodeId: "diff", label: view.diff.path, text: view.diff.text },
    );
  if (!view.pinnedContext && view.contexts.length > 1)
    out.push(
      choice(
        "context",
        "Context",
        view.contexts.map((name) => ({ id: name, label: name })),
        view.context,
      ),
    );
  if (!view.pinnedNamespace && view.namespaces.length > 0)
    out.push(
      choice(
        "namespace",
        "Namespace",
        [
          { id: ALL_NAMESPACES, label: "All namespaces" },
          ...view.namespaces.map((name) => ({ id: name, label: name })),
        ],
        view.allNamespaces ? ALL_NAMESPACES : view.namespace || null,
      ),
    );
  out.push(
    choice(
      "kind",
      "Resource",
      KINDS.map((id) => ({ id, label: id })),
      view.kind,
    ),
  );
  if (view.grid) {
    const { rows, hidden } = fitted(view.grid, config);
    out.push(
      rows.length === 0
        ? text("empty", `No ${view.kind} here.`)
        : {
            kind: "table",
            nodeId: "resources",
            columns: view.grid.columns
              .slice(0, 8)
              .map((label) => ({ label, align: "left" as const })),
            rows: rows.map((row) => row.slice(0, 8)),
          },
    );
    if (hidden > 0) out.push(text("more", `… ${hidden} more: narrow with a namespace.`));
  }
  out.push(
    {
      kind: "input",
      nodeId: "describe",
      label: "Describe (kind/name, Enter runs it)",
      value: "",
      maxBytes: 300,
    },
    {
      kind: "input",
      nodeId: "diff-path",
      label: "Diff a manifest (workspace path, Enter runs it)",
      value: view.diff?.path ?? "",
      maxBytes: 1024,
    },
    { kind: "button", nodeId: "refresh", label: "Refresh" },
  );
  return out;
}
