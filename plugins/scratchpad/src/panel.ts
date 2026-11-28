import type { Configuration } from "./config.ts";
import { chunks } from "./markdown.ts";
import type { Pad } from "./store.ts";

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

/** A pad being written. The text is one line here: `\n` stands for a new line. */
export interface Editor {
  /** The name being edited; empty for a new pad. */
  readonly original: string;
  readonly name: string;
  /** Undefined keeps the text as it is (it is too long for a field). */
  readonly text: string | undefined;
}

export interface PanelState {
  readonly config: Configuration;
  readonly notice: string;
  /** The pads in the order the list shows. */
  readonly pads: readonly Pad[];
  readonly selected: Pad | undefined;
  readonly pinned: Pad | undefined;
  readonly editor: Editor | undefined;
  readonly confirm: boolean;
}

const FIELD_BYTES = 4000;
/** Chunks of one pad drawn as text; a group holds at most 32 children. */
const CHUNKS = 20;
export const toLine = (text: string) => text.replaceAll("\n", "\\n");
export const fromLine = (line: string) => line.replaceAll("\\n", "\n");
export const fitsField = (text: string) => Buffer.byteLength(toLine(text)) <= FIELD_BYTES;

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const input = (nodeId: string, label: string, value: string, maxBytes = 200): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes,
});
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What the client's Attach button puts in the message. */
export const attachment = (config: Configuration, pad: Pad) =>
  config.attachTemplate
    .replaceAll("{name}", () => pad.name)
    .replaceAll("{text}", () => pad.text.trimEnd());

/** Text, copy and attach for a pad; the held text is not drawn, the buttons name it. */
function holding(pad: Pad, held: string, config: Configuration, copy: boolean): Node[] {
  if (pad.text.trim() === "") return [];
  return [
    text(`payload:${held}`, attachment(config, pad)),
    button(`client:insert:payload:${held}`, config.attachLabel),
    ...(copy ? [button(`client:copy:payload:${held}`, config.copyLabel)] : []),
  ];
}

function padText(id: string, pad: Pad, config: Configuration, lines = Infinity): Node[] {
  const lineList = pad.text.split("\n");
  const shown = lineList.length > lines ? lineList.slice(0, lines).join("\n") : pad.text;
  const made = chunks(shown, config, CHUNKS).map((chunk, at) => text(`${id}${at + 1}`, chunk));
  if (made.length === 0) return [text(`${id}empty`, "This pad is empty.")];
  if (lineList.length > lines)
    made.push(text(`${id}more`, `${plural(lineList.length - lines, "more line")} not shown.`));
  return made;
}

function editorNodes(editor: Editor): Node[] {
  return [
    {
      kind: "group",
      nodeId: "editor",
      label: editor.original === "" ? "New pad" : `Edit ${editor.original}`,
      children: [
        input("ed-name", "Name", editor.name, 48),
        editor.text === undefined
          ? text("ed-text-kept", "The text is too long for a field and stays as it is.")
          : input(
              "ed-text",
              "Notes (\\n for a new line; Markdown is shown formatted)",
              editor.text,
              FIELD_BYTES,
            ),
        button("ed-save", "Save"),
        button("ed-cancel", "Cancel"),
      ],
    },
  ];
}

function chosenNodes(pad: Pad, state: PanelState): Node[] {
  const { config } = state;
  const pinned = state.pinned?.name === pad.name;
  return [
    ...padText("b", pad, config),
    input("add", "Add a line (\\n for a new line)", "", FIELD_BYTES),
    ...(state.confirm
      ? [
          text("confirm", `Delete “${pad.name}”? This removes its notes.`),
          button("delete-yes", "Delete it"),
          button("cancel", "Keep it"),
        ]
      : [
          ...holding(pad, "pad", config, true),
          button("edit", config.editLabel),
          button(pinned ? "unpin" : "pin", pinned ? config.unpinLabel : config.pinLabel),
          button("delete", config.deleteLabel),
        ]),
  ];
}

/** The /pad panel: the pinned pad, the list, the chosen pad with its controls, then quick capture. */
export function panelChildren(state: PanelState): Node[] {
  const { config, editor, pads, selected, pinned } = state;
  const nodes: Node[] = [];
  if (state.notice !== "") nodes.push(text("notice", state.notice));
  if (editor !== undefined) return [...nodes, ...editorNodes(editor)];
  if (pinned !== undefined && pinned.name !== selected?.name)
    nodes.push({
      kind: "group",
      nodeId: "pinned",
      label: `${config.pinGlyph} ${pinned.name}`,
      children: [
        ...padText("q", pinned, config, config.pinnedLines),
        ...holding(pinned, "pin", config, false),
      ],
    });
  if (pads.length === 0)
    nodes.push(
      text(
        "empty",
        "No pads yet. Press New pad, or select text and press Add selection; the agent can keep notes here too.",
      ),
    );
  else
    nodes.push({
      kind: "choice",
      nodeId: "pick",
      label: `Pads (${pads.length})`,
      options: pads.map((pad, at) => ({
        id: `p${at + 1}`,
        label: pad.name === pinned?.name ? `${config.pinGlyph} ${pad.name}` : pad.name,
      })),
      selectedId:
        selected === undefined
          ? null
          : `p${pads.findIndex((pad) => pad.name === selected.name) + 1}`,
    });
  if (selected !== undefined)
    nodes.push({
      kind: "group",
      nodeId: "chosen",
      label: selected.name,
      children: chosenNodes(selected, state),
    });
  nodes.push(button("new", config.newLabel));
  nodes.push(button("client:selection:pad-add", config.selectionLabel));
  nodes.push(button("client:clipboard:pad-add", config.clipboardLabel));
  nodes.push(button("refresh", "Refresh"));
  return nodes;
}
