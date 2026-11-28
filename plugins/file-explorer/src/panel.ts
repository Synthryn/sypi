import type { Configuration, FileAction } from "./config.ts";
import type { Row } from "./tree.ts";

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
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(
  nodes: readonly Node[],
): ("text" | "button" | "input" | "choice" | "group")[] {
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

/** Node ids are limited to 256 bytes; a button that cannot be named is left out. */
const ID_BYTES = 240;
export const FILTER_BYTES = 128;
/** The text is drawn in a proportional face, where plain spaces are narrow: em spaces make the levels read. */
const INDENT = "\u2003\u2003";
/** Where a folder's caret stands, for a file's row to line up with its siblings. */
const FILE_SLOT = "\u2003 ";

const MARKS: Readonly<Record<string, { word: string; letter: string; symbol: string }>> = {
  M: { word: "modified", letter: "M", symbol: "●" },
  A: { word: "added", letter: "A", symbol: "+" },
  "?": { word: "untracked", letter: "?", symbol: "?" },
  D: { word: "deleted", letter: "D", symbol: "−" },
  R: { word: "renamed", letter: "R", symbol: "→" },
  U: { word: "in conflict", letter: "U", symbol: "!" },
};

export const markWord = (mark: string): string => MARKS[mark]?.word ?? "";

/** What the panel draws for the selected file, computed by the consumer from the disk. */
export interface Detail {
  readonly path: string;
  readonly facts: string;
  /** The preview as a fenced code block, or a sentence when there is nothing to show; undefined when closed. */
  readonly preview: string | undefined;
  readonly previewMore: boolean;
  readonly previewBack: boolean;
}

export interface PanelInput {
  readonly config: Configuration;
  /** The workspace folder's name. */
  readonly root: string;
  readonly rows: readonly Row[];
  readonly capped: boolean;
  readonly offset: number;
  readonly selected: string | undefined;
  readonly filter: string;
  readonly marks: ReadonlyMap<string, string>;
  readonly dirty: ReadonlySet<string>;
  /** Paths the agent changed recently and the folders above them. */
  readonly agent: ReadonlySet<string>;
  readonly detail: Detail | undefined;
  readonly inRepo: boolean;
  readonly notice: string;
}

function rowLabel(row: Row, input: PanelInput): string {
  const { config } = input;
  if (row.left > 0)
    return `${INDENT.repeat(row.depth)}… ${row.left} more here (narrow with the filter)`;
  const mark = config.markers ? input.marks.get(row.id) : undefined;
  const glyph =
    mark === undefined
      ? undefined
      : MARKS[mark]?.[config.markerStyle === "letters" ? "letter" : "symbol"];
  const changed = !mark && row.dir && config.markers && input.dirty.has(row.id) ? "•" : "";
  const agent = config.highlightAgent && input.agent.has(row.id) ? config.agentGlyph : "";
  const caret = row.dir ? `${row.open ? config.openGlyph : config.closedGlyph} ` : FILE_SLOT;
  const tags = [glyph ?? changed, agent].filter((part) => part !== "");
  return `${INDENT.repeat(row.depth)}${caret}${row.name}${row.dir ? "/" : ""}${tags.length > 0 ? `  ${tags.join(" ")}` : ""}`.slice(
    0,
    1000,
  );
}

/** The mention that attaches a file to the next message. */
export const mentionOf = (path: string): string | undefined =>
  path.includes('"') ? undefined : /\s/u.test(path) ? `@"${path}"` : `@${path}`;

const intent = (verb: "insert" | "copy" | "edit", text: string, label: string): Node[] => {
  const nodeId = `client:${verb}:${text}`;
  return Buffer.byteLength(nodeId) > ID_BYTES ? [] : [{ kind: "button", nodeId, label }];
};

function actionButtons(detail: Detail, actions: readonly FileAction[]): Node[] {
  const mention = mentionOf(detail.path);
  const make: Record<FileAction, () => Node[]> = {
    attach: () => (mention === undefined ? [] : intent("insert", mention, "Attach to message")),
    edit: () => intent("edit", detail.path, "Open in editor"),
    copy: () => intent("copy", detail.path, "Copy path"),
    preview: () => [
      {
        kind: "button",
        nodeId: "preview",
        label: detail.preview === undefined ? "Preview" : "Close preview",
      },
    ],
  };
  return actions.flatMap((action) => make[action]());
}

function detailNode(detail: Detail, config: Configuration): Node {
  return {
    kind: "group",
    nodeId: "detail",
    label: detail.path,
    children: [
      { kind: "text", nodeId: "facts", text: detail.facts },
      ...actionButtons(detail, config.actions),
      ...(detail.preview === undefined
        ? []
        : [{ kind: "text" as const, nodeId: "code", text: detail.preview }]),
      ...(detail.previewBack
        ? [{ kind: "button" as const, nodeId: "pv-back", label: "Earlier lines" }]
        : []),
      ...(detail.previewMore
        ? [{ kind: "button" as const, nodeId: "pv-more", label: "Later lines" }]
        : []),
    ],
  };
}

export function panelChildren(input: PanelInput): Node[] {
  const { config, rows, offset, detail } = input;
  const page = Math.max(1, config.rowsShown);
  const shown = rows.slice(offset, offset + page);
  const pages = Math.max(1, Math.ceil(rows.length / page));
  const here = Math.floor(offset / page) + 1;
  const searching = input.filter !== "";
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  const changes = input.marks.size;
  out.push({
    kind: "text",
    nodeId: "summary",
    text: [
      searching
        ? `${rows.length}${input.capped ? "+" : ""} files match "${input.filter}"`
        : `${input.root}/`,
      ...(config.markers && input.inRepo
        ? [changes === 0 ? "no changes" : `${changes} changed`]
        : []),
    ].join("  ·  "),
  });
  out.push({
    kind: "input",
    nodeId: "filter",
    label: "Filter files",
    value: input.filter,
    maxBytes: FILTER_BYTES,
  });
  // The selected file comes before the tree: the panel is short and its buttons must stay in view.
  if (detail) out.push(detailNode(detail, config));
  if (shown.length === 0)
    out.push({
      kind: "text",
      nodeId: "empty",
      text: searching
        ? `No file matches "${input.filter}".`
        : "Nothing to list here (check the hidden files and ignore settings).",
    });
  else
    out.push({
      kind: "choice",
      nodeId: "tree",
      label: searching ? "Matches" : "Files",
      options: shown.map((row) => ({ id: row.id, label: rowLabel(row, input) })),
      selectedId: shown.some((row) => row.id === input.selected) ? (input.selected ?? null) : null,
    });
  if (pages > 1 || input.capped)
    out.push({
      kind: "text",
      nodeId: "page",
      text: `Rows ${offset + 1}-${offset + shown.length} of ${rows.length}${input.capped ? "+" : ""}  ·  page ${here}/${pages}`,
    });
  if (offset > 0) out.push({ kind: "button", nodeId: "prev", label: "Previous rows" });
  if (offset + page < rows.length) out.push({ kind: "button", nodeId: "next", label: "Next rows" });
  out.push({ kind: "button", nodeId: "refresh", label: "Refresh" });
  if (!searching) out.push({ kind: "button", nodeId: "collapse", label: "Collapse all" });
  return out;
}
