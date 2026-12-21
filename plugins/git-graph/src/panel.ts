import type { Configuration } from "./config.ts";
import type { Change, Detail } from "./detail.ts";
import type { Row } from "./lanes.ts";
import { age, type Branch, type Ref } from "./log.ts";
import { byline, graphLines, refText } from "./text.ts";
import { clip } from "@synthryn/sypi/sdk/host";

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
  | { kind: "diff"; nodeId: string; label: string; text: string }
  | { kind: "image"; nodeId: string; path: string; alt: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** Which of the optional node kinds the client draws; the others become plainer ones. */
export interface Drawn {
  readonly badges: boolean;
  readonly code: boolean;
  readonly image: boolean;
  readonly diff: boolean;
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

/** What the person has chosen in the panel; one per session. */
export interface View {
  /** "" is the settings' scope, `all` every branch, anything else a branch, tag or range. */
  range: string;
  author: string;
  path: string;
  offset: number;
  /** Full hash of the commit whose detail shows. */
  selected: string;
  /** Position of the file whose diff shows, among the commit's changes. */
  file: number;
}

export const newView = (): View => ({
  range: "",
  author: "",
  path: "",
  offset: 0,
  selected: "",
  file: 0,
});

export interface Shown {
  readonly rows: readonly Row[];
  readonly more: boolean;
  readonly branches: readonly Branch[];
  /** The graph picture, when one was drawn. */
  readonly picture: string | undefined;
  readonly detail: { readonly detail: Detail; readonly diff: string } | undefined;
}

export interface PanelInput {
  readonly view: View;
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly notice: string;
  readonly nowSeconds: number;
  /** Absent when the history could not be read; the notice says why. */
  readonly shown: Shown | undefined;
}

/** A node id is at most 256 bytes. */
const ID_BYTES = 250;
/** Hash length in a `/graph` command the person sends: long enough to stay unique. */
const COMMAND_HASH = 12;

/** A button id that runs a client verb on `value`; a value too long for a node id is cut. */
function clientId(verb: "insert" | "copy", value: string): string {
  let kept = value;
  while (Buffer.byteLength(`client:${verb}:${kept}`) > ID_BYTES) kept = kept.slice(0, -10);
  return `client:${verb}:${kept}`;
}

const fill = (template: string, values: Readonly<Record<string, string>>) =>
  Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), template);

const TONES: Readonly<Record<Ref["kind"], Tone>> = {
  head: "success",
  branch: "info",
  remote: "neutral",
  tag: "warning",
};

function branchChoice(input: PanelInput, shown: Shown): Node {
  const { range } = input.view;
  const listed = shown.branches.some((branch) => branch.name === range);
  const all = range === "all" || (range === "" && input.config.scope === "all");
  return {
    kind: "choice",
    nodeId: "branch",
    label: "Branch",
    options: [
      { id: "all", label: "All branches" },
      ...shown.branches.map((branch) => ({
        id: `b:${branch.name}`,
        label: branch.current ? `${branch.name} (current)` : branch.name,
      })),
    ],
    selectedId: all ? "all" : listed ? `b:${range}` : null,
  };
}

/** The filters, below the list so the graph comes first. */
function filterGroup(input: PanelInput, shown: Shown): Node {
  const { view } = input;
  const listed = shown.branches.some((branch) => branch.name === view.range);
  return {
    kind: "group",
    nodeId: "filters",
    label: "Filters",
    children: [
      branchChoice(input, shown),
      {
        kind: "input",
        nodeId: "range",
        label: "Branch, tag or range (main..feature)",
        value: view.range === "all" || listed ? "" : view.range,
        maxBytes: 200,
      },
      {
        kind: "input",
        nodeId: "author",
        label: "Author contains",
        value: view.author,
        maxBytes: 128,
      },
      {
        kind: "input",
        nodeId: "path",
        label: "Only commits touching",
        value: view.path,
        maxBytes: 512,
      },
    ],
  };
}

function summary(input: PanelInput, shown: Shown, drawn: Drawn): Node {
  const { view, config } = input;
  const from = view.offset + 1;
  const items: { label: string; tone: Tone }[] = [
    {
      label:
        shown.rows.length === 0
          ? "no commits"
          : `commits ${from}-${view.offset + shown.rows.length}${shown.more ? "+" : ""}`,
      tone: "neutral",
    },
  ];
  const scope = view.range === "" ? config.scope : view.range;
  items.push({ label: scope === "all" ? "all branches" : scope, tone: "info" });
  if (view.author !== "") items.push({ label: `author ${view.author}`, tone: "info" });
  if (view.path !== "") items.push({ label: `path ${view.path}`, tone: "info" });
  return drawn.badges
    ? { kind: "badges", nodeId: "summary", items }
    : { kind: "text", nodeId: "summary", text: items.map((item) => item.label).join(" · ") };
}

function graphNode(input: PanelInput, shown: Shown): Node {
  if (shown.picture !== undefined && input.drawn.image)
    return { kind: "image", nodeId: "image", path: shown.picture, alt: "Commit graph" };
  const lines = graphLines(shown.rows, input.config, input.nowSeconds).join("\n");
  return input.drawn.code
    ? { kind: "code", nodeId: "lines", language: "", text: lines }
    : { kind: "text", nodeId: "lines", text: lines };
}

function commitChoice(input: PanelInput, shown: Shown): Node {
  const { config, view } = input;
  return {
    kind: "choice",
    nodeId: "commit",
    label: "Commit",
    options: shown.rows.map((row) => ({
      id: row.commit.hash,
      label: clip(
        [
          row.commit.hash.slice(0, config.hashLength),
          clip(row.commit.subject, 64),
          ...(config.showRefs && row.commit.refs.length > 0
            ? [`(${refText(row.commit.refs)})`]
            : []),
          byline(row, config, input.nowSeconds),
        ]
          .filter((part) => part !== "")
          .join("  "),
        200,
      ),
    })),
    selectedId: shown.rows.some((row) => row.commit.hash === view.selected) ? view.selected : null,
  };
}

function changeLabel(change: Change): string {
  const counts =
    change.added === null || change.deleted === null
      ? "binary"
      : `+${change.added} -${change.deleted}`;
  const name = change.from === "" ? change.path : `${change.from} → ${change.path}`;
  return clip(`${change.status}  ${name}  ${counts}`, 300);
}

function detailNodes(input: PanelInput, found: NonNullable<Shown["detail"]>): Node {
  const { config, view, drawn } = input;
  const { detail, diff } = found;
  const { commit } = detail;
  const short = commit.hash.slice(0, config.hashLength);
  const children: Node[] = [];
  if (commit.refs.length > 0)
    children.push(
      drawn.badges
        ? {
            kind: "badges",
            nodeId: "refs",
            items: commit.refs.slice(0, 32).map((ref) => ({
              label: ref.kind === "tag" ? `tag ${ref.name}` : ref.name,
              tone: ref.current ? "success" : TONES[ref.kind],
            })),
          }
        : { kind: "text", nodeId: "refs", text: refText(commit.refs) },
    );
  children.push({
    kind: "text",
    nodeId: "meta",
    text: `${commit.author} <${commit.email}> · ${new Date(commit.at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC (${age(commit.at, input.nowSeconds, "relative")})\n${commit.hash}${
      commit.parents.length > 0
        ? `\nparent ${commit.parents.map((p) => p.slice(0, config.hashLength)).join(", ")}`
        : "\nroot commit"
    }`,
  });
  if (commit.body !== "")
    children.push({ kind: "text", nodeId: "body", text: clip(commit.body, 2000) });
  const merge = commit.parents.length > 1 ? " against the first parent" : "";
  children.push({
    kind: "text",
    nodeId: "stat",
    text: `${detail.totalFiles} file${detail.totalFiles === 1 ? "" : "s"} changed${merge}, +${detail.added} -${detail.deleted}${
      detail.totalFiles > detail.changes.length ? ` (first ${detail.changes.length} listed)` : ""
    }`,
  });
  const change = detail.changes[view.file];
  if (detail.changes.length > 0)
    children.push({
      kind: "choice",
      nodeId: "file",
      label: "Changed files",
      options: detail.changes.map((entry, at) => ({ id: `f${at}`, label: changeLabel(entry) })),
      selectedId: change ? `f${view.file}` : null,
    });
  if (change) {
    const body = diff === "" ? "No textual changes." : diff;
    children.push(
      drawn.diff && diff !== ""
        ? { kind: "diff", nodeId: "diff", label: change.path, text: body }
        : drawn.code
          ? { kind: "code", nodeId: "diff", language: "diff", text: body }
          : { kind: "text", nodeId: "diff", text: body },
    );
  }
  const target = commit.refs.find((ref) => ref.kind === "branch" && !ref.current)?.name;
  const named = target ?? commit.hash.slice(0, COMMAND_HASH);
  const values = { hash: short, subject: commit.subject };
  children.push(
    { kind: "button", nodeId: clientId("copy", commit.hash), label: config.copyLabel },
    {
      kind: "button",
      nodeId: clientId("insert", fill(config.explainPrompt, values)),
      label: config.explainLabel,
    },
    {
      kind: "button",
      nodeId: clientId("insert", `/graph checkout ${named}`),
      label: config.checkoutLabel,
    },
    {
      kind: "button",
      nodeId: clientId("insert", `/graph cherry-pick ${commit.hash.slice(0, COMMAND_HASH)}`),
      label: config.pickLabel,
    },
    {
      kind: "button",
      nodeId: clientId("insert", `/graph revert ${commit.hash.slice(0, COMMAND_HASH)}`),
      label: config.revertLabel,
    },
    { kind: "input", nodeId: "newbranch", label: config.branchLabel, value: "", maxBytes: 200 },
    { kind: "button", nodeId: "close", label: "Close" },
  );
  return {
    kind: "group",
    nodeId: "detail",
    label: clip(`${short}  ${commit.subject}`, 120),
    children,
  };
}

export function panelChildren(input: PanelInput): Node[] {
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  const { view } = input;
  // A history that could not be read still shows the filters, so a mistyped range can be fixed.
  const shown = input.shown ?? {
    rows: [],
    more: false,
    branches: [],
    picture: undefined,
    detail: undefined,
  };
  if (input.shown !== undefined) out.push(summary(input, shown, input.drawn));
  if (input.shown !== undefined && shown.rows.length === 0)
    out.push({ kind: "text", nodeId: "none", text: "No commits match." });
  else if (shown.rows.length > 0)
    out.push(
      { kind: "group", nodeId: "graph-group", label: "Graph", children: [graphNode(input, shown)] },
      commitChoice(input, shown),
    );
  if (view.offset > 0) out.push({ kind: "button", nodeId: "prev", label: "Newer" });
  if (shown.more) out.push({ kind: "button", nodeId: "next", label: "Older" });
  if (shown.detail) out.push(detailNodes(input, shown.detail));
  out.push(filterGroup(input, shown), { kind: "button", nodeId: "refresh", label: "Refresh" });
  return out;
}
