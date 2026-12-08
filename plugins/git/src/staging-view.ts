import { settings } from "./config.ts";
import { hunkText, type FileDiff, type Hunk, type Side } from "./staging.ts";
import { isStaged, type Entry } from "./status.ts";

export type View = "split" | "inline" | "hunks";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "diff"; nodeId: string; label: string; text: string; layout?: "split" | "unified" }
  | { kind: "code"; nodeId: string; language: string; text: string };

/** What the staging screen shows and what its controls act on. */
export interface Staging {
  /** The changed files listed (at most `MAX_FILES`); `more` were left out. */
  entries: Entry[];
  more: number;
  at: number;
  side: Side;
  page: number;
  view: View;
  /** The change as last shown; an action is refused if git's current output differs. */
  diff: FileDiff;
  /** Hunks whose changed lines are being picked, with the text in their Lines box. */
  picking: Map<number, string>;
  /** Files with staged changes, listed or not. */
  staged: number;
  /** A discard waiting for its confirmation. */
  confirm?: { hunk: number; lines: string } | undefined;
}

export const MAX_FILES = 24;
const HUNK_CHARS = 12_000;
const LINE_CHARS = 160;

export const sides = (entry: Entry): Side[] => [
  ...(entry.worktree !== " " ? (["unstaged"] as const) : []),
  ...(isStaged(entry) ? (["staged"] as const) : []),
];

const marks = (entry: Entry) =>
  sides(entry)
    .map((side) => (side === "unstaged" && entry.worktree === "?" ? "untracked" : side))
    .join(", ");

const stat = (hunk: Hunk) => `+${hunk.added} -${hunk.deleted}`;

/** The hunk cut at a line boundary to fit one diff node. */
function shown(hunk: Hunk): { text: string; cut: boolean } {
  let size = 0;
  const lines = hunk.lines.filter((line) => (size += line.length + 1) <= HUNK_CHARS);
  return { text: hunkText({ ...hunk, lines }), cut: lines.length < hunk.lines.length };
}

/** The changed lines of a hunk with the numbers the Lines box takes. */
function numbered(hunk: Hunk): string {
  let n = 0;
  return hunk.lines
    .filter((line) => line[0] === "+" || line[0] === "-")
    .map((line) => `${String(++n).padStart(3)} ${line.slice(0, LINE_CHARS)}`)
    .join("\n")
    .slice(0, HUNK_CHARS);
}

function hunkNodes(s: Staging, hunk: Hunk, at: number): Node[] {
  const picking = s.picking.has(at);
  const staged = s.side === "staged";
  const label = `Hunk ${at + 1} of ${s.diff.hunks.length}  ${stat(hunk)}${hunk.heading.trim() ? `  ${hunk.heading.trim()}` : ""}`;
  const body = shown(hunk);
  const nodes: Node[] =
    s.view === "hunks"
      ? [
          {
            kind: "text",
            nodeId: `h${at}`,
            text: `${label}\n@@ -${hunk.oldStart} +${hunk.newStart} @@`,
          },
        ]
      : [
          {
            kind: "diff",
            nodeId: `h${at}`,
            label: `${label}${body.cut ? "  (cut)" : ""}`,
            text: body.text,
            layout: s.view === "split" ? "split" : "unified",
          },
        ];
  if (picking)
    nodes.push(
      { kind: "code", nodeId: `n${at}`, language: "diff", text: numbered(hunk) },
      {
        kind: "input",
        nodeId: `l${at}`,
        label: `Lines of hunk ${at + 1} (1-${hunk.changed}, like 1-3,5; empty is all)`,
        value: s.picking.get(at) ?? "",
        maxBytes: 200,
      },
    );
  nodes.push({
    kind: "choice",
    nodeId: `a${at}`,
    label: `Hunk ${at + 1}`,
    options: [
      {
        id: "apply",
        label: `${staged ? "Unstage" : "Stage"} ${picking ? "selected lines" : "hunk"}`,
      },
      { id: "pick", label: picking ? "Whole hunk" : "Select lines" },
      ...(staged
        ? []
        : [{ id: "discard", label: `Discard ${picking ? "selected lines" : "hunk"}...` }]),
    ],
    selectedId: null,
  });
  return nodes;
}

/** The staging screen: files, the side and view, one page of hunks, the discard prompt and the commit box. */
export function stagingNodes(s: Staging, message: string): Node[] {
  const entry = s.entries[s.at];
  const diff = s.diff;
  const nodes: Node[] = [
    // First button of the screen: when Review changes is pressed the keyboard lands here, so the screen opens at its top.
    { kind: "button", nodeId: "back", label: "Back" },
    {
      kind: "choice",
      nodeId: "file",
      label: "File",
      options: s.entries.map((item, index) => ({
        id: String(index),
        label: `${item.path}  (${marks(item)})`,
      })),
      selectedId: String(s.at),
    },
  ];
  if (s.more > 0)
    nodes.push({
      kind: "text",
      nodeId: "more",
      text: `${s.more} more changed files are not listed; use git for those.`,
    });
  const available = entry ? sides(entry) : [];
  nodes.push(
    {
      kind: "choice",
      nodeId: "side",
      label: "Changes",
      options: available.map((side) => ({
        id: side,
        label: side === "staged" ? "Staged (index)" : "Unstaged (working tree)",
      })),
      selectedId: s.side,
    },
    {
      kind: "choice",
      nodeId: "view",
      label: "View",
      options: [
        { id: "split", label: "Split" },
        { id: "inline", label: "Inline" },
        { id: "hunks", label: "Hunks" },
      ],
      selectedId: s.view,
    },
  );
  if (diff.whole) {
    const staged = s.side === "staged";
    nodes.push(
      {
        kind: "text",
        nodeId: "whole",
        text: diff.untracked
          ? `${diff.path} is not tracked yet; staging adds the whole file.`
          : `${diff.path}: ${
              diff.header
                .filter((line) => !line.startsWith("diff --git"))
                .slice(0, 4)
                .join("; ") || "no text changes"
            }. This change moves as a whole file.`,
      },
      {
        kind: "choice",
        nodeId: "w",
        label: "File",
        options: [{ id: "apply", label: staged ? "Unstage file" : "Stage file" }],
        selectedId: null,
      },
    );
  } else {
    const per = settings().stagingHunksPerPage;
    const pages = Math.max(1, Math.ceil(diff.hunks.length / per));
    const first = s.page * per;
    nodes.push({
      kind: "text",
      nodeId: "page",
      text: `Hunks ${first + 1}-${Math.min(diff.hunks.length, first + per)} of ${diff.hunks.length}`,
    });
    diff.hunks.slice(first, first + per).forEach((hunk, offset) => {
      nodes.push(...hunkNodes(s, hunk, first + offset));
    });
    if (s.page > 0) nodes.push({ kind: "button", nodeId: "prev", label: "Previous hunks" });
    if (s.page < pages - 1) nodes.push({ kind: "button", nodeId: "next", label: "Next hunks" });
  }
  if (s.confirm)
    nodes.push(
      {
        kind: "text",
        nodeId: "warn",
        text: `Discard ${s.confirm.lines.trim() ? `lines ${s.confirm.lines.trim()} of` : "all of"} hunk ${s.confirm.hunk + 1} in ${diff.path}? The lines are removed from the file and cannot be restored by SyPi.`,
      },
      { kind: "button", nodeId: "confirm", label: "Discard" },
      { kind: "button", nodeId: "keep", label: "Keep changes" },
    );
  nodes.push(
    {
      kind: "text",
      nodeId: "staged",
      text: `${s.staged} ${s.staged === 1 ? "file is" : "files are"} staged.`,
    },
    {
      kind: "input",
      nodeId: "message",
      label: "Commit message (empty: one is written for you to edit)",
      value: message,
      maxBytes: 8192,
    },
    { kind: "button", nodeId: "commit", label: "Commit" },
  );
  return nodes;
}
