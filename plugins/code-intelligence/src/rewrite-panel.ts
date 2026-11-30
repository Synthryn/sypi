import type { Proposal } from "./rewrite.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "diff"; nodeId: string; label: string; text: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };
export type NodeKind = Node["kind"];

export const IDLE =
  "No rewrite proposed. When the assistant proposes a structural rewrite, its files appear here: pick the ones to change and apply them; each file is shown for your approval before it is written.";
/** Files drawn per page: each carries a diff, and a published tree stays well inside one host frame. */
export const PAGE = 5;
/** What the panel shows for one session. */
export interface View {
  readonly proposal: Proposal | undefined;
  readonly selected: ReadonlySet<string>;
  readonly page: number;
  readonly notice: string;
}

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });

/** The files still waiting to be written, in proposal order. */
export const pending = (proposal: Proposal) =>
  proposal.files.filter((file) => !proposal.applied.has(file.path));
export const pages = (proposal: Proposal) =>
  Math.max(1, Math.ceil(pending(proposal).length / PAGE));

/** The registered view draws every node kind it declares; each publication declares only what it uses. */
export function panelChildren({ proposal, selected, page, notice }: View): Node[] {
  const head = notice === "" ? [] : [text("notice", notice)];
  if (!proposal) return [...head, text("status", IDLE)];
  const waiting = pending(proposal);
  if (waiting.length === 0)
    return [
      ...head,
      text(
        "status",
        proposal.files.length === 0
          ? `Nothing matches \`${clip(proposal.pattern, 80)}\`.`
          : "Every file of this proposal was written.",
      ),
    ];
  const [count, chosen] = [
    waiting.reduce((sum, file) => sum + file.edits.length, 0),
    waiting.filter((file) => selected.has(file.path)).length,
  ];
  const total = pages(proposal);
  const at = Math.min(page, total - 1);
  const shown = waiting.slice(at * PAGE, (at + 1) * PAGE);
  return [
    ...head,
    // The first button of a view is drawn as its primary one.
    button("apply", `Apply (${chosen})`),
    button("discard", "Discard"),
    text(
      "status",
      `${plural(count, "match", "matches")} in ${plural(waiting.length, "file")}: \`${clip(proposal.pattern, 60)}\` → \`${clip(proposal.replacement, 60)}\``,
    ),
    ...(total > 1
      ? [
          {
            kind: "group" as const,
            nodeId: "pager",
            label: `Page ${at + 1} of ${total}`,
            children: [button("prev", "Previous"), button("next", "Next")],
          },
        ]
      : []),
    ...shown.map((file): Node => {
      const id = String(proposal.files.indexOf(file));
      return {
        kind: "group",
        nodeId: `f${id}`,
        label: plural(file.edits.length, "change"),
        children: [
          button(
            `toggle:${id}`,
            `${selected.has(file.path) ? "[x]" : "[ ]"} ${clip(file.path, 48)} · ${file.edits.length}`,
          ),
          { kind: "diff", nodeId: `d${id}`, label: clip(file.path, 200), text: file.diff },
        ],
      };
    }),
  ];
}

const kindsOf = (node: Node): NodeKind[] => [
  node.kind,
  ...(node.kind === "group" ? node.children.flatMap(kindsOf) : []),
];
/** The interactions a published tree uses: the host requires the declaration to match them exactly. */
export const interactionsOf = (children: readonly Node[]): NodeKind[] => [
  ...new Set<NodeKind>(["group", ...children.flatMap(kindsOf)]),
];
