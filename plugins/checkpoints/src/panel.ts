import { plural } from "@synthryn/sypi/sdk/host";
import { diffText } from "./diff.ts";
import type { Configuration } from "./config.ts";
import type { FileChange, Store, Turn } from "./store.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface View {
  readonly turns: readonly Turn[];
  readonly store: Store;
  readonly config: Configuration;
  readonly notice: string;
  /** Paths that changed since the agent left them, when a restore is waiting for the user's word. */
  readonly conflicts: readonly { readonly path: string; readonly why: string }[] | undefined;
  readonly insideGit: boolean;
  readonly bytes: number;
  /** The turn whose prompt a restore just freed: its "put the prompt back" button leads the panel. */
  readonly freed?: Turn | undefined;
}

/** Bytes of one delivery the panel stays under (a host frame is 65536). */
const BUDGET = 56_000;
const LINE = 200;
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });

const kb = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`);
const clock = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");

function state(file: FileChange): string {
  if (file.skipped) return file.skipped === "too-large" ? "not saved: too large" : "not saved";
  if (file.before === null) return "created";
  if (file.after === null) return "deleted";
  return "modified";
}

function describe(store: Store, file: FileChange, lines: number): { body: string; stats: string } {
  const read = (id: string | null | undefined): string | undefined | null =>
    id === null ? "" : id === undefined ? undefined : (store.get(id)?.toString("utf8") ?? null);
  const before = read(file.before);
  const after = read(file.after);
  if (before === undefined)
    return {
      body: "The earlier content was not kept, so this change cannot be restored.",
      stats: "",
    };
  if (before === null || after === null || after === undefined)
    return { body: "The saved copy is no longer available.", stats: "" };
  if (before.includes("\0") || after.includes("\0")) return { body: "Binary file.", stats: "" };
  const diff = diffText(before, after, lines);
  const shown = diff.lines.map((line) => (line.length > LINE ? `${line.slice(0, LINE)}…` : line));
  return {
    body: [...shown, ...(diff.truncated ? ["… more changes not shown"] : [])].join("\n"),
    stats: `  +${diff.added} -${diff.removed}`,
  };
}

/** Lines added and removed by a turn's files (those not reverted), from the kept snapshots. */
export function turnCounts(store: Store, turn: Turn): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const file of turn.files) {
    if (file.undone) continue;
    const before =
      file.before === null
        ? ""
        : file.before
          ? store.get(file.before)?.toString("utf8")
          : undefined;
    const after =
      file.after === null ? "" : file.after ? store.get(file.after)?.toString("utf8") : undefined;
    if (
      before === undefined ||
      after === undefined ||
      before.includes("\0") ||
      after.includes("\0")
    )
      continue;
    const diff = diffText(before, after, 0);
    added += diff.added;
    removed += diff.removed;
  }
  return { added, removed };
}

const unkeptNote = (count: number) =>
  `${count} more files a command changed were not kept; they cannot be restored.`;

export function cardText(store: Store, turn: Turn, max = 8): string {
  const lines = turn.files.slice(0, max).map((file) => {
    const { stats } = describe(store, file, 0);
    return `- ${file.path} (${file.undone ? "reverted" : state(file)})${stats}`;
  });
  const more = turn.files.length - lines.length;
  const { added, removed } = turnCounts(store, turn);
  return [
    `Files changed in turn #${turn.n}: ${turn.files.length} (+${added} -${removed})`,
    ...lines,
    ...(more > 0 ? [`… ${more} more`] : []),
    ...(turn.unkept ? [unkeptNote(turn.unkept)] : []),
    "/rewind shows the diffs; /undo reverts the turn.",
  ].join("\n");
}

/** The nodes that put a turn's prompt back in the message box: its text rides in a hidden payload node. */
function promptNodes(turn: Turn, key: string, label: string): Node[] {
  if (!turn.prompt) return [];
  return [
    text(`payload:${key}`, turn.prompt.slice(0, 1500)),
    button(`client:insert:payload:${key}`, label),
  ];
}

function turnNode(view: View, turn: Turn, lines: number, last: boolean): Node {
  const { config, store } = view;
  const shown = turn.files.slice(0, config.filesShown);
  const undone = turn.files.filter((file) => file.undone !== undefined).length;
  const files: Node[] = shown.map((file, at): Node => {
    const id = `${turn.n}:${at}`;
    const { body, stats } = describe(store, file, lines);
    return {
      kind: "group",
      nodeId: `file:${id}`,
      label: `${file.path}  ${file.undone ? "reverted" : state(file)}${stats}`,
      children: [
        ...(body === "" ? [] : [text(`diff:${id}`, body)]),
        file.undone
          ? button(`rf:${id}`, "Redo this file")
          : button(`uf:${id}`, "Restore this file"),
      ],
    };
  });
  const extra = turn.files.length - shown.length;
  const buttons: Node[] = [
    ...(undone < turn.files.length ? [button(`u:${turn.n}`, "Restore this turn")] : []),
    ...(undone > 0 ? [button(`r:${turn.n}`, "Redo this turn")] : []),
    ...(last ? [] : [button(`w:${turn.n}`, "Rewind to before this turn")]),
    ...promptNodes(turn, `prompt-${turn.n}`, "Edit this prompt"),
  ];
  const label = `#${turn.n}  ${clock(turn.at)}  ${plural(turn.files.length, "file")}${
    undone === turn.files.length ? "  (all reverted)" : undone > 0 ? `  (${undone} reverted)` : ""
  }${turn.label === "" ? "" : `  ${turn.label}`}`;
  return {
    kind: "group",
    nodeId: `turn:${turn.n}`,
    label: label.slice(0, 400),
    children: [
      ...files,
      ...(extra > 0 ? [text(`more:${turn.n}`, `${extra} more files in this turn.`)] : []),
      ...(turn.unkept ? [text(`unkept:${turn.n}`, unkeptNote(turn.unkept))] : []),
      ...buttons,
    ],
  };
}

function build(view: View, lines: number): Node[] {
  const { turns, config } = view;
  const newest = turns.toReversed().slice(0, config.turnsShown);
  return [
    ...(view.notice === "" ? [] : [text("notice", view.notice)]),
    ...(view.freed
      ? promptNodes(view.freed, "freed", "Put the prompt back in the message box")
      : []),
    ...(view.conflicts
      ? [
          text(
            "conflicts",
            `These files are not as the agent left them:\n${view.conflicts
              .slice(0, 12)
              .map((item) => `- ${item.path} (${item.why})`)
              .join("\n")}\nOverwriting replaces what is there now.`,
          ),
          button("force", "Overwrite anyway"),
          button("cancel", "Keep my files"),
        ]
      : []),
    text(
      "summary",
      turns.length === 0
        ? "No checkpoints yet: they are taken just before the agent edits or writes a file."
        : `${plural(turns.length, "turn")} with changes, ${kb(view.bytes)} of snapshots. ${view.config.captureCommands && view.insideGit ? "Files changed by commands are caught through git." : "Edits made by running commands are not tracked."}`,
    ),
    ...(view.insideGit && config.gitHint
      ? [
          text(
            "git",
            "This folder is a git repository: `git diff` compares with the last commit and `git restore -- <path>` brings a file back from it; checkpoints cover changes since the agent started editing.",
          ),
        ]
      : []),
    ...newest.map((turn) => turnNode(view, turn, lines, turn === turns.at(-1))),
    ...(turns.length > newest.length
      ? [text("older", `${turns.length - newest.length} older turns are kept but not listed.`)]
      : []),
    button("refresh", "Refresh"),
  ];
}

/** The /rewind panel; the diffs shrink until the whole delivery fits one host frame. */
export function panelChildren(view: View): Node[] {
  let lines = view.config.diffLines;
  let nodes = build(view, lines);
  while (Buffer.byteLength(JSON.stringify(nodes)) > BUDGET && lines > 0) {
    lines = Math.floor(lines / 2);
    nodes = build(view, lines);
  }
  return nodes;
}

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "group")[] {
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
