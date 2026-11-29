import type { Configuration } from "./config.ts";
import type { Dataset } from "./dataset.ts";
import { Refusal } from "./infer.ts";
import { clip, plural, type Node } from "./nodes.ts";
import { isContainer, keyPath, preview, query, typeName, type Hit } from "./pathq.ts";

export interface TreeState {
  /** The node the tree shows, as a path from the root. */
  treePath: string;
  /** First child shown. */
  treeFrom: number;
  /** A path query; its matches replace the children until it is empty. */
  treeQuery: string;
}

/** The node at the state's path (the root when the path no longer resolves), with its children. */
export function treeAt(data: Dataset, state: TreeState) {
  const found = query(data.value, state.treePath, 1)[0];
  const node: Hit = found ?? { path: "$", value: data.value };
  const children: Hit[] = Array.isArray(node.value)
    ? node.value.map((value, i) => ({ path: keyPath(node.path, i), value }))
    : isContainer(node.value)
      ? Object.entries(node.value).map(([key, value]) => ({ path: keyPath(node.path, key), value }))
      : [];
  return { node, children };
}

/** Matches of the query, or the reason it cannot run. */
export function treeMatches(data: Dataset, source: string): Hit[] | string {
  try {
    return query(data.value, source, 200);
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

const label = (hit: Hit, parent: string) =>
  clip(
    hit.path.startsWith(parent)
      ? hit.path.slice(parent.length).replace(/^\./u, "") || hit.path
      : hit.path,
    40,
  );

export function treeChildren(state: TreeState, config: Configuration, data: Dataset): Node[] {
  const { node, children } = treeAt(data, state);
  const out: Node[] = [
    { kind: "text", nodeId: "path", text: `${node.path} · ${typeName(node.value)}` },
    {
      kind: "input",
      nodeId: "tquery",
      label: config.queryLabel,
      value: state.treeQuery,
      maxBytes: 400,
    },
  ];
  if (state.treeQuery.trim() !== "") {
    const matches = treeMatches(data, state.treeQuery);
    if (typeof matches === "string")
      return [...out, { kind: "text", nodeId: "qerror", text: matches }];
    const shown = matches.slice(0, config.treeRows);
    out.push({
      kind: "text",
      nodeId: "qcount",
      text: `${plural(matches.length, "match", "matches")}${matches.length > shown.length ? `, first ${shown.length} shown` : ""}`,
    });
    if (shown.length === 0) return out;
    out.push({
      kind: "table",
      nodeId: "qrows",
      columns: [
        { label: "Path", align: "left" },
        { label: "Value", align: "left" },
      ],
      rows: shown.map((hit) => [clip(hit.path, 60), preview(hit.value, config.cellChars * 2)]),
    });
    out.push({
      kind: "choice",
      nodeId: "jump",
      label: config.openLabel,
      options: shown.map((hit, i) => ({ id: String(i), label: clip(hit.path, 60) })),
      selectedId: null,
    });
    return out;
  }
  if (state.treePath !== "$") out.push({ kind: "button", nodeId: "up", label: config.upLabel });
  if (Array.isArray(node.value))
    out.push({ kind: "button", nodeId: "usetable", label: config.useAsTableLabel });
  if (children.length === 0) {
    out.push({
      kind: "text",
      nodeId: "leaf",
      text: preview(node.value, 4000),
    });
    return out;
  }
  const from = Math.min(state.treeFrom, Math.max(0, children.length - 1));
  const page = children.slice(from, from + config.treeRows);
  out.push({
    kind: "table",
    nodeId: "children",
    columns: [
      { label: "Key", align: "left" },
      { label: "Type", align: "left" },
      { label: "Value", align: "left" },
    ],
    rows: page.map((hit) => [
      label(hit, node.path),
      typeName(hit.value),
      preview(hit.value, config.cellChars * 2),
    ]),
  });
  out.push({
    kind: "text",
    nodeId: "crange",
    text: `Children ${from + 1}-${from + page.length} of ${children.length}`,
  });
  out.push({
    kind: "choice",
    nodeId: "open",
    label: config.openLabel,
    options: page.map((hit, i) => ({ id: String(from + i), label: label(hit, node.path) })),
    selectedId: null,
  });
  if (from > 0) out.push({ kind: "button", nodeId: "tree:prev", label: config.prevLabel });
  if (from + config.treeRows < children.length)
    out.push({ kind: "button", nodeId: "tree:next", label: config.nextLabel });
  return out;
}
