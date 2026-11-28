import type { Configuration, Direction } from "./config.ts";
import { busiest, cycles, focus, orphans, type Deps, type Focus } from "./graph.ts";
import { focusLines } from "./text.ts";

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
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
  | { kind: "code"; nodeId: string; language: string; text: string }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "image"; nodeId: string; path: string; alt: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** Which of the optional node kinds the client draws; the others become plainer ones. */
export interface Drawn {
  readonly badges: boolean;
  readonly code: boolean;
  readonly image: boolean;
  readonly table: boolean;
}

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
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

/** What the person has chosen in the panel; one per session. Unset fields follow the settings. */
export interface View {
  file: string;
  direction: Direction | undefined;
  depth: number | undefined;
}

export const newView = (): View => ({ file: "", direction: undefined, depth: undefined });

/** What the panel draws, read from the workspace. */
export interface Shown {
  readonly deps: Deps;
  readonly focus: Focus | undefined;
  readonly direction: Direction;
  readonly depth: number;
  /** The neighbourhood picture, when one was drawn. */
  readonly picture: string | undefined;
}

export interface PanelInput {
  readonly view: View;
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly notice: string;
  /** Absent when the workspace could not be read; the notice says why. */
  readonly shown: Shown | undefined;
}

/** A node id is at most 256 bytes. */
const ID_BYTES = 250;

/** A button id that runs a client verb on `value`; a value too long for a node id is cut. */
function clientId(verb: "insert" | "copy", value: string): string {
  let kept = value;
  while (Buffer.byteLength(`client:${verb}:${kept}`) > ID_BYTES) kept = kept.slice(0, -10);
  return `client:${verb}:${kept}`;
}

const code = (input: PanelInput, nodeId: string, lines: string[]): Node =>
  input.drawn.code
    ? { kind: "code", nodeId, language: "", text: lines.join("\n") }
    : { kind: "text", nodeId, text: lines.join("\n") };

function summary(input: PanelInput, shown: Shown): Node {
  const { members } = cycles(shown.deps);
  const loops = new Set(members.values()).size;
  const items: { label: string; tone: Tone }[] = [
    { label: `${shown.deps.files.length} files`, tone: "neutral" },
    { label: `${shown.deps.edges} imports`, tone: "neutral" },
    {
      label: loops === 0 ? "no cycles" : `${loops} cycle${loops === 1 ? "" : "s"}`,
      tone: loops === 0 ? "success" : "danger",
    },
  ];
  if (shown.deps.capped)
    items.push({ label: `first ${input.config.maxFiles} files`, tone: "warning" });
  return input.drawn.badges
    ? { kind: "badges", nodeId: "summary", items }
    : { kind: "text", nodeId: "summary", text: items.map((item) => item.label).join(" · ") };
}

function focusGroup(input: PanelInput, shown: Shown, focused: Focus): Node {
  const { config } = input;
  const children: Node[] = [
    {
      kind: "text",
      nodeId: "focus-note",
      text: `${focused.file}: ${focused.level.size - 1} files within ${shown.depth} level${shown.depth === 1 ? "" : "s"}, ${focused.edges.length} imports between them`,
    },
  ];
  if (shown.picture !== undefined && input.drawn.image)
    children.push({
      kind: "image",
      nodeId: "image",
      path: shown.picture,
      alt: `Imports around ${focused.file}`,
    });
  else
    children.push(code(input, "lines", focusLines(shown.deps, focused, shown.direction, config)));
  return { kind: "group", nodeId: "graph-group", label: "Around the focused file", children };
}

/** What breaks if the focused file changes: every file that imports it, directly or not. */
function impactGroup(input: PanelInput, shown: Shown, focused: Focus): Node {
  const { config } = input;
  const reverse = focus(shown.deps, focused.file, "in", config.maxDepth);
  const prompt = config.impactPrompt.replaceAll("{file}", focused.file);
  return {
    kind: "group",
    nodeId: "impact",
    label: "What breaks if this changes",
    children: [
      code(input, "impact-lines", focusLines(shown.deps, reverse, "in", config)),
      { kind: "button", nodeId: clientId("insert", prompt), label: config.impactLabel },
      { kind: "button", nodeId: clientId("copy", focused.file), label: config.copyLabel },
    ],
  };
}

function busiestNode(input: PanelInput, top: ReturnType<typeof busiest>): Node {
  if (input.drawn.table)
    return {
      kind: "table",
      nodeId: "busiest",
      columns: [
        { label: "File", align: "left" },
        { label: "Imported by", align: "right" },
        { label: "Imports", align: "right" },
      ],
      rows: top.map((row) => [row.file, String(row.in), String(row.out)]),
    };
  return code(
    input,
    "busiest",
    top.map((row) => `${String(row.in).padStart(4)} importers  ${row.file}`),
  );
}

const optionId = (at: number) => `p${at}`;

/** The most imported files, as the rows to pick a focus from. */
export const topOf = (deps: Deps, config: Configuration) => busiest(deps, config.topRows);

function filters(input: PanelInput, shown: Shown, top: ReturnType<typeof busiest>): Node {
  const { config, view } = input;
  const depths = Array.from({ length: config.maxDepth }, (_, at) => at + 1);
  return {
    kind: "group",
    nodeId: "filters",
    label: "Focus",
    children: [
      {
        kind: "input",
        nodeId: "file",
        label: "File (path, or the end of one)",
        value: view.file,
        maxBytes: 512,
      },
      {
        kind: "choice",
        nodeId: "direction",
        label: "Follow",
        options: [
          { id: "both", label: "Imports and importers" },
          { id: "out", label: "What it imports" },
          { id: "in", label: "What imports it" },
        ],
        selectedId: shown.direction,
      },
      {
        kind: "choice",
        nodeId: "depth",
        label: "Levels",
        options: depths.map((depth) => ({ id: String(depth), label: String(depth) })),
        selectedId: String(shown.depth),
      },
      ...(top.length > 0
        ? [
            {
              kind: "choice" as const,
              nodeId: "pick",
              label: "Pick a most imported file",
              options: top.map((row, at) => ({
                id: optionId(at),
                label: `${row.in}  ${row.file}`.slice(0, 200),
              })),
              selectedId: null,
            },
          ]
        : []),
    ],
  };
}

export function panelChildren(input: PanelInput): Node[] {
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  const { shown, config } = input;
  if (shown === undefined) return [...out, { kind: "button", nodeId: "refresh", label: "Refresh" }];
  const { deps } = shown;
  out.push(summary(input, shown));
  if (deps.files.length === 0)
    out.push({
      kind: "text",
      nodeId: "none",
      text: "No source files found: check the languages, include and exclude settings.",
    });
  if (shown.focus)
    out.push(focusGroup(input, shown, shown.focus), impactGroup(input, shown, shown.focus));
  const top = topOf(deps, config);
  if (top.length > 0)
    out.push({
      kind: "group",
      nodeId: "busiest-group",
      label: "Most imported files",
      children: [busiestNode(input, top)],
    });
  const loops = cycles(deps).cycles.slice(0, config.cycleRows);
  if (config.cycleRows > 0)
    out.push({
      kind: "group",
      nodeId: "cycles",
      label: "Import cycles",
      children: [
        loops.length === 0
          ? { kind: "text", nodeId: "cycles-none", text: "No import cycles." }
          : code(
              input,
              "cycles-lines",
              loops.map(
                (loop) =>
                  `${loop.path.join(" -> ")}${loop.size > loop.path.length - 1 ? `  (${loop.size} files)` : ""}`,
              ),
            ),
      ],
    });
  const lone = orphans(deps, config.entryPoints);
  if (config.orphanRows > 0 && lone.length > 0)
    out.push({
      kind: "group",
      nodeId: "orphans",
      label: `Files nothing imports (${lone.length})`,
      children: [
        code(input, "orphan-lines", [
          ...lone.slice(0, config.orphanRows),
          ...(lone.length > config.orphanRows ? [`+${lone.length - config.orphanRows} more`] : []),
        ]),
      ],
    });
  out.push(filters(input, shown, top), { kind: "button", nodeId: "refresh", label: "Refresh" });
  return out;
}
