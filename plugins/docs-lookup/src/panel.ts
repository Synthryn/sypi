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
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] };

type Interaction = Node["kind"];
/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Interaction[] {
  const kinds = new Set<Interaction>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

/** What the panel shows of the package that is open. */
export interface Open {
  readonly title: string;
  readonly badges: { label: string; tone: Tone }[];
  readonly query: string;
  /** Search results: a row per section, in the order the `hit` choice lists them. */
  readonly hits: { label: string; row: string[] }[];
  readonly sections: { label: string }[];
  readonly selected: number | null;
  readonly hit: number | null;
  readonly section:
    | {
        readonly title: string;
        readonly language: string;
        readonly text: string;
        readonly more: boolean;
        readonly less: boolean;
        readonly origin: string;
        readonly ask: string;
      }
    | undefined;
}
export interface PanelState {
  readonly notice: string;
  readonly filter: string;
  readonly deps: { label: string }[];
  readonly total: number;
  readonly pick: number | null;
  readonly open: Open | undefined;
}

/** Longest id a client button may carry. */
const ID_BYTES = 240;
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const input = (nodeId: string, label: string, value: string, maxBytes = 200): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes,
});
const intent = (verb: "insert" | "copy", payload: string, label: string): Node[] => {
  const nodeId = `client:${verb}:${payload}`;
  return Buffer.byteLength(nodeId) > ID_BYTES ? [] : [button(nodeId, label)];
};

function openNodes(open: Open): Node[] {
  const out: Node[] = [{ kind: "badges", nodeId: "badges", items: open.badges }];
  out.push(input("query", "Search these docs", open.query));
  if (open.hits.length > 0)
    out.push(
      {
        kind: "table",
        nodeId: "hits",
        columns: [
          { label: "Section", align: "left" },
          { label: "Snippet", align: "left" },
        ],
        rows: open.hits.map((hit) => hit.row),
      },
      {
        kind: "choice",
        nodeId: "hit",
        label: "Open a match",
        options: open.hits.map((hit, at) => ({ id: `h${at}`, label: hit.label })),
        selectedId: open.hit === null ? null : `h${open.hit}`,
      },
    );
  else if (open.query !== "") out.push(text("nohits", `Nothing matches “${open.query}”.`));
  out.push({
    kind: "choice",
    nodeId: "section",
    label: `Sections (${open.sections.length})`,
    options: open.sections.map((section, at) => ({ id: `s${at}`, label: section.label })),
    selectedId: open.selected === null ? null : `s${open.selected}`,
  });
  const section = open.section;
  if (section) {
    out.push(
      section.language === "markdown"
        ? {
            kind: "group",
            nodeId: "body",
            label: section.title,
            children: [text("text", section.text)],
          }
        : {
            kind: "group",
            nodeId: "body",
            label: section.title,
            children: [
              { kind: "code", nodeId: "code", language: section.language, text: section.text },
            ],
          },
    );
    if (section.less) out.push(button("less", "Earlier lines"));
    if (section.more) out.push(button("more", "More lines"));
    out.push(
      ...intent("insert", section.ask, "Ask the model about this"),
      ...intent("copy", section.origin, "Copy source"),
    );
  }
  out.push(button("reload", "Fetch again"), button("close", "Close package"));
  return out;
}

export function panelChildren(state: PanelState): Node[] {
  const out: Node[] = [];
  if (state.notice !== "") out.push(text("notice", state.notice));
  out.push({
    kind: "group",
    nodeId: "packages",
    label: `Packages (${state.total})`,
    children: [
      input("open", "Look up a package by name", ""),
      input("filter", "Filter the workspace's dependencies", state.filter),
      ...(state.deps.length === 0
        ? [
            text(
              "nodeps",
              state.filter === ""
                ? "No dependencies found in this workspace's manifests."
                : "No dependency matches.",
            ),
          ]
        : [
            {
              kind: "choice" as const,
              nodeId: "pick",
              label: "Dependencies",
              options: state.deps.map((dep, at) => ({ id: `d${at}`, label: dep.label })),
              selectedId: state.pick === null ? null : `d${state.pick}`,
            },
          ]),
    ],
  });
  if (state.open)
    out.push({
      kind: "group",
      nodeId: "package",
      label: state.open.title,
      children: openNodes(state.open),
    });
  out.push(button("refresh", "Refresh"));
  return out;
}
