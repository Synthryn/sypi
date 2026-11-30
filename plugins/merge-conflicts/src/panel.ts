import type { Operation } from "./git.ts";
import type { FileInfo, Listing, Shown } from "./service.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | {
      kind: "input";
      nodeId: string;
      label: string;
      value: string;
      maxBytes: number;
      multiline: true;
      rows: number;
    }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" }[];
      rows: string[][];
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };
export type NodeKind = Node["kind"];

export const IDLE =
  "Use /conflicts when a merge, rebase, cherry-pick or revert stops on a conflict: each conflict side by side, take ours, theirs or both, edit the result, then mark the file resolved.";
/** What the edit box takes: the same cap as the model tool's replacement text. */
export const EDIT_BYTES = 12_000;
/** The longest conflict the edit box is filled with; a longer one starts empty rather than cut. */
const PREFILL_CHARS = 6000;
const ROWS = 12;
const CELL = 48;
/** The longest path a button id can carry. */
const ID_BYTES = 200;

/** What the panel shows: the listing, and the one conflict being looked at when a file is open. */
export interface View {
  readonly notice: string;
  readonly listing: Listing | undefined;
  readonly open: Shown | undefined;
  /** 0-based position among the file's conflicts. */
  readonly at: number;
  /** The edit box's text when the person has typed in it. */
  readonly draft: string | undefined;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
// No icons: a client draws a secondary button's icon alone, and these must read as words.
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const TITLE: Record<Operation, string> = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  "cherry-pick": "Cherry-pick in progress",
  revert: "Revert in progress",
  none: "Conflicts",
};
/** Which side is which depends on what git was doing; the person must not have to remember. */
const SIDES: Partial<Record<Operation, string>> = {
  merge: "Ours is your branch, theirs is the branch being merged in.",
  rebase: "Ours is the branch you rebase onto, theirs is your commit being replayed.",
  "cherry-pick": "Ours is your branch, theirs is the commit being picked.",
  revert: "Ours is your branch, theirs is the change being undone.",
};

/** The nodes of one published tree. */
export function panelChildren(view: View): Node[] {
  const head = view.notice === "" ? [] : [text("notice", view.notice)];
  if (view.open) return [...head, ...fileNodes(view)];
  return [...head, ...listNodes(view.listing)];
}

function listNodes(listing: Listing | undefined): Node[] {
  const files = listing?.files ?? [];
  const refresh = button("refresh", "Refresh");
  if (listing === undefined || files.length === 0)
    return [
      text(
        "status",
        listing === undefined ? IDLE : "No conflicts. Nothing is waiting to be resolved.",
      ),
      refresh,
    ];
  const side = SIDES[listing.operation];
  return [
    text(
      "status",
      `${TITLE[listing.operation]}: ${plural(files.length, "file")} in conflict.${side ? ` ${side}` : ""}`,
    ),
    ...files.slice(0, 24).map(fileNode),
    ...(files.length > 24
      ? [
          text(
            "more",
            `${files.length - 24} more files are not listed; ask the assistant or use git.`,
          ),
        ]
      : []),
    refresh,
  ];
}

function fileNode(file: FileInfo, at: number): Node {
  const id = `f${at}`;
  const meta = [file.state, file.text && file.hunks > 0 ? plural(file.hunks, "conflict") : ""]
    .filter(Boolean)
    .join(" · ");
  const ok = Buffer.byteLength(file.path) <= ID_BYTES;
  const action = !file.text
    ? []
    : file.hunks > 0
      ? [button(`open:${file.path}`, "Review conflicts")]
      : [button(`stage:${file.path}`, "Mark resolved")];
  return group(id, file.path, [
    text(`${id}-meta`, file.note === "" ? meta : `${meta}. ${file.note}`),
    ...(ok
      ? action
      : [
          text(
            `${id}-long`,
            "This path is too long for a panel button; use the assistant's tools.",
          ),
        ]),
  ]);
}

const lines = (body: string | undefined): string[] =>
  body === undefined || body === "" ? [] : body.split("\n");

function fileNodes({ open, at, draft }: View): Node[] {
  const back = button("back", "All files");
  const hunk = open?.hunks[0];
  if (!open || !hunk)
    return [
      text("clean", `${open?.path ?? "This file"} has no conflict markers left.`),
      button("stage", "Mark resolved (git add)"),
      back,
    ];
  const base = hunk.base !== undefined;
  const side = (title: string, label: string) => ({
    label: clip(label === "" ? title : `${title} · ${label}`, CELL),
    align: "left" as const,
  });
  const [ours, theirs, mid] = [lines(hunk.ours), lines(hunk.theirs), lines(hunk.base)];
  const height = Math.max(ours.length, theirs.length, mid.length);
  const rows = Array.from({ length: Math.min(height, ROWS) }, (_, row) => {
    const cells = [ours[row], theirs[row]];
    return (base ? [cells[0], mid[row], cells[1]] : cells).map((cell) =>
      clip((cell ?? "").replaceAll("\t", "  "), CELL),
    );
  });
  const more = height - rows.length;
  const filled = prefill(hunk);
  const total = open.total;
  // The first button of a view is drawn as its primary one, so the resolve choices come before navigation.
  return [
    text(
      "where",
      `${open.path} · conflict ${at + 1} of ${total} · lines ${hunk.startLine}–${hunk.endLine}`,
    ),
    {
      kind: "table",
      nodeId: "sides",
      columns: base
        ? [
            side("Ours", hunk.oursLabel),
            side("Base", hunk.baseLabel),
            side("Theirs", hunk.theirsLabel),
          ]
        : [side("Ours", hunk.oursLabel), side("Theirs", hunk.theirsLabel)],
      rows,
    },
    ...(more > 0 ? [text("more", `… ${plural(more, "more line")} in this conflict`)] : []),
    group("take", "Resolve this conflict", [
      button("take:ours", "Take ours"),
      button("take:theirs", "Take theirs"),
      button("take:both", "Take both"),
      button("take:both-theirs-first", "Both, theirs first"),
    ]),
    ...(total > 1
      ? [group("nav", "Go to", [button("prev", "Previous"), button("next", "Next")])]
      : []),
    {
      kind: "input",
      nodeId: "edit",
      label: filled === "" && height > 0 ? "Edit result (too long to prefill)" : "Edit result",
      value: draft ?? filled,
      maxBytes: EDIT_BYTES,
      multiline: true,
      rows: 6,
    },
    button("edit-apply", "Use edited text"),
    back,
  ];
}

/** The text of the box when nothing was typed: both sides, ours first, the starting point for a hand merge. */
export const prefill = (hunk: { ours: string; theirs: string }): string => {
  const both = [...lines(hunk.ours), ...lines(hunk.theirs)].join("\n");
  return both.length > PREFILL_CHARS ? "" : both;
};

const kindsOf = (node: Node): NodeKind[] => [
  node.kind,
  ...(node.kind === "group" ? node.children.flatMap(kindsOf) : []),
];
/** The interactions a published tree uses: the host requires the declaration to match them exactly. */
export function interactionsOf(children: readonly Node[]): NodeKind[] {
  return [...new Set<NodeKind>(["group", ...children.flatMap(kindsOf)])];
}
