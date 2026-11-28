import type { Configuration } from "./config.ts";
import { promptedOf, render } from "./vars.ts";
import { refOf, type Snippet } from "./store.ts";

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
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "code"; nodeId: string; language: string; text: string };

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

/** A snippet being written. The body is one line here: `\n` stands for a new line. */
export interface Editor {
  /** The ref being edited; empty for a new snippet. */
  readonly original: string;
  readonly name: string;
  readonly folder: string;
  readonly tags: string;
  readonly description: string;
  /** Undefined keeps the body as it is (it is too long for a field). */
  readonly body: string | undefined;
}

export interface PanelState {
  readonly config: Configuration;
  readonly notice: string;
  readonly query: string;
  /** `""` for everything, `f:<folder>` or `t:<tag>`. */
  readonly filter: string;
  readonly folders: readonly string[];
  readonly tags: readonly string[];
  /** Everything the query and filter match, in order. */
  readonly matches: readonly Snippet[];
  readonly total: number;
  readonly selected: Snippet | undefined;
  readonly values: Readonly<Record<string, string>>;
  readonly known: Readonly<Record<string, string>>;
  readonly editor: Editor | undefined;
  readonly confirm: boolean;
  readonly problems: readonly string[];
  /** Whether the client draws `code` nodes. */
  readonly code: boolean;
}

/** Longest id a client button may carry. */
const ID_BYTES = 240;
/** Longest text a button may copy or insert through a held text (the client's default limit for one). */
const PAYLOAD_BYTES = 32_768;
const FIELD_BYTES = 4000;
export const toLine = (body: string) => body.replaceAll("\n", "\\n");
export const fromLine = (line: string) => line.replaceAll("\\n", "\n");
export const fitsField = (body: string) => Buffer.byteLength(toLine(body)) <= FIELD_BYTES;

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

/** What the client's insert button puts in the message: the text filled in, or a pointer when it will not fit. */
export function insertion(
  snippet: Snippet,
  state: Pick<PanelState, "config" | "values" | "known">,
): {
  whole: string | undefined;
  /** The whole text fits in a button's id, so no held text is needed. */
  inline: boolean;
  pointer: string | undefined;
  missing: string[];
} {
  const done = render(snippet.body, state.values, state.known);
  const fits = (value: string) => Buffer.byteLength(`client:insert:${value}`) <= ID_BYTES;
  const pointer = state.config.referenceTemplate.replaceAll("{name}", refOf(snippet));
  const complete = done.missing.length === 0 && Buffer.byteLength(done.text) <= PAYLOAD_BYTES;
  return {
    whole: complete ? done.text : undefined,
    inline: complete && fits(done.text),
    pointer: fits(pointer) ? pointer : undefined,
    missing: done.missing,
  };
}

function previewNodes(snippet: Snippet, state: PanelState): Node[] {
  const { config } = state;
  const done = render(snippet.body, state.values, state.known);
  const lines = done.text.split("\n");
  const shown = lines.slice(0, config.previewLines).join("\n");
  const prompted = promptedOf(snippet.body);
  const act = insertion(snippet, state);
  const out: Node[] = [];
  if (snippet.description !== "") out.push(text("description", snippet.description));
  if (snippet.tags.length > 0)
    out.push(text("tags", snippet.tags.map((tag) => `#${tag}`).join("  ")));
  if (prompted.length > 0)
    out.push({
      kind: "group",
      nodeId: "fill",
      label: "Fill in",
      children: prompted.map((variable) =>
        input(
          `var:${variable.name}`,
          variable.fallback === undefined
            ? variable.name
            : `${variable.name} (default: ${variable.fallback})`,
          state.values[variable.name] ?? "",
          1000,
        ),
      ),
    });
  out.push(
    state.code
      ? { kind: "code", nodeId: "preview-code", language: snippet.language, text: shown }
      : text("preview-code", shown),
  );
  if (lines.length > config.previewLines)
    out.push(
      text("preview-more", `${plural(lines.length - config.previewLines, "more line")} not shown.`),
    );
  if (act.missing.length > 0)
    out.push(text("missing", `Fill in ${act.missing.join(", ")} to insert it.`));
  const actions: Node[] = [];
  if (act.whole !== undefined) {
    const held = "payload:whole";
    if (!act.inline) out.push(text(held, act.whole));
    const named = act.inline ? act.whole : held;
    actions.push(button(`client:insert:${named}`, config.insertLabel));
    if (!act.inline || Buffer.byteLength(`client:copy:${named}`) <= ID_BYTES)
      actions.push(button(`client:copy:${named}`, config.copyLabel));
  } else if (act.missing.length === 0) {
    out.push(
      text(
        "long",
        "Too long to put in the message whole; the model can read it with snippets.get.",
      ),
    );
    if (act.pointer !== undefined)
      actions.push(button(`client:insert:${act.pointer}`, config.referenceLabel));
  }
  actions.push(button("edit", "Edit"));
  actions.push(button("delete", "Delete"));
  return [
    ...out,
    ...(state.confirm
      ? [
          text("confirm", `Delete “${refOf(snippet)}”? This removes its file.`),
          button("delete-yes", "Delete it"),
          button("cancel", "Keep it"),
        ]
      : actions),
  ];
}

function editorNodes(editor: Editor): Node[] {
  return [
    {
      kind: "group",
      nodeId: "editor",
      label: editor.original === "" ? "New snippet" : `Edit ${editor.original}`,
      children: [
        input("ed-name", "Name", editor.name, 48),
        input("ed-folder", "Folder (such as work/prompts; empty for none)", editor.folder, 150),
        input("ed-tags", "Tags (comma separated)", editor.tags, 200),
        input("ed-desc", "Description", editor.description, 300),
        editor.body === undefined
          ? text("ed-body-kept", "The text is too long for a field and stays as it is.")
          : input(
              "ed-body",
              "Text (\\n for a new line; {{name}} for a variable)",
              editor.body,
              FIELD_BYTES,
            ),
        button("ed-save", "Save"),
        button("ed-cancel", "Cancel"),
      ],
    },
  ];
}

/** The /snip panel: search, the library, the chosen snippet with its form, then import and export. */
export function panelChildren(state: PanelState): Node[] {
  const { config, editor } = state;
  const nodes: Node[] = [];
  if (state.notice !== "") nodes.push(text("notice", state.notice));
  if (editor !== undefined) return [...nodes, ...editorNodes(editor)];
  nodes.push(input("search", "Search snippets", state.query, 128));
  const page = state.matches.slice(0, config.listShown);
  if (state.total === 0)
    nodes.push(
      text(
        "empty",
        "No snippets yet. Press New snippet, import a markdown file or ask the model to save one.",
      ),
    );
  else if (page.length === 0) nodes.push(text("none", "No snippet matches."));
  else
    nodes.push({
      kind: "choice",
      nodeId: "pick",
      label: `Snippets (${state.matches.length}${state.matches.length === state.total ? "" : ` of ${state.total}`})`,
      options: page.map((snippet, at) => ({
        id: `s${at + 1}`,
        label: `${refOf(snippet)}${snippet.tags.length > 0 ? `  ·  ${snippet.tags.map((tag) => `#${tag}`).join(" ")}` : ""}`,
      })),
      selectedId:
        state.selected === undefined
          ? null
          : (() => {
              const at = page.findIndex(
                (snippet) => refOf(snippet) === refOf(state.selected as Snippet),
              );
              return at < 0 ? null : `s${at + 1}`;
            })(),
    });
  if (state.matches.length > page.length)
    nodes.push(
      text(
        "more",
        `${plural(state.matches.length - page.length, "more snippet")}; narrow the search to see them.`,
      ),
    );
  if (state.selected !== undefined)
    nodes.push({
      kind: "group",
      nodeId: "chosen",
      label: refOf(state.selected),
      children: previewNodes(state.selected, state),
    });
  if (state.folders.length + state.tags.length > 0)
    nodes.push({
      kind: "choice",
      nodeId: "filter",
      label: "Browse by folder or tag",
      options: [
        { id: "all", label: "Everything" },
        ...state.folders.slice(0, 30).map((folder) => ({ id: `f:${folder}`, label: `${folder}/` })),
        ...state.tags.slice(0, 30).map((tag) => ({ id: `t:${tag}`, label: `#${tag}` })),
      ],
      selectedId: state.filter === "" ? "all" : state.filter,
    });
  nodes.push(button("new", "New snippet"));
  nodes.push(button("client:selection:snip-new", config.selectionLabel));
  nodes.push(button("client:clipboard:snip-new", config.clipboardLabel));
  nodes.push(input("import", "Import a .md file or folder from the workspace", "", 200));
  if (state.matches.length > 0)
    nodes.push(
      button("export", `Export ${plural(state.matches.length, "snippet")} to ${config.exportPath}`),
    );
  if (state.problems.length > 0)
    nodes.push(text("problems", `Skipped files:\n${state.problems.slice(0, 8).join("\n")}`));
  nodes.push(button("refresh", "Refresh"));
  return nodes;
}
