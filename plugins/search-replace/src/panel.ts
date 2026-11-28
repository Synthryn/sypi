import type { Configuration } from "./config.ts";
import type { FileHits, Found, Hit } from "./search.ts";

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
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
    }
  | { kind: "diff"; nodeId: string; label: string; text: string }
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

/** What one session's panel holds. */
export interface State {
  query: string;
  include: string;
  exclude: string;
  replace: string;
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  replacing: boolean;
  /** Whether the include and exclude fields show (they always do when one holds a glob). */
  filters: boolean;
  page: number;
  /** Files left out of the replacement. */
  skipped: Set<string>;
  found: Found | undefined;
  notice: string;
}

export interface PanelInput {
  readonly config: Configuration;
  readonly state: State;
  /** The diff each shown file would get, when replacing. */
  readonly diffs: ReadonlyMap<string, string>;
  /** Whether the client draws `diff` nodes. */
  readonly drawnDiff: boolean;
}

/** What one frame may hold (64 KiB) after the fixed parts, shared by the files on a page. */
const FRAME_SHARE = 44_000;
export const diffBudget = (config: Configuration, files: number) =>
  Math.min(config.diffKiB * 1024, Math.floor(FRAME_SHARE / 2 / Math.max(1, files)));

const clipBytes = (text: string, max: number) => {
  let out = text;
  while (Buffer.byteLength(out) > max) out = out.slice(0, Math.floor(out.length * 0.9));
  return out;
};

/** A line cut to `previewChars` around its first match, each match between the highlight marks. */
export function preview(hit: Hit, config: Configuration): string {
  const { text } = hit;
  const first = hit.ranges[0]?.[0] ?? 0;
  let from =
    text.length <= config.previewChars
      ? 0
      : Math.max(0, Math.min(first - 24, text.length - config.previewChars));
  while (from < first && /\s/u.test(text.charAt(from))) from++;
  const to = Math.min(text.length, from + config.previewChars);
  let out = from > 0 ? "…" : "";
  let at = from;
  for (const [a, b] of hit.ranges) {
    if (a >= to) break;
    if (b <= from) continue;
    const lo = Math.max(a, from);
    const hi = Math.min(b, to);
    out += `${text.slice(at, lo)}${config.highlightOpen}${text.slice(lo, hi)}${config.highlightClose}`;
    at = hi;
  }
  return clipBytes(`${out}${text.slice(at, to)}${to < text.length ? "…" : ""}`, 1000);
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const toggle = (id: string, label: string, on: boolean, config: Configuration): Node => ({
  kind: "button",
  nodeId: `toggle:${id}`,
  label: `${label}: ${on ? config.onText : config.offText}`,
});

function fileGroup(file: FileHits, at: number, input: PanelInput, share: number): Node {
  const { config, state } = input;
  const shown = file.hits.slice(0, config.linesShown);
  const rows: string[][] = [];
  let used = 0;
  for (const hit of shown) {
    const row = [String(hit.line), preview(hit, config)];
    used += Buffer.byteLength(row.join()) + 16;
    if (rows.length > 0 && used > share) break;
    rows.push(row);
  }
  const children: Node[] = [
    {
      kind: "table",
      nodeId: `lines:${at}`,
      columns: [
        { label: "Line", align: "right" },
        { label: "Match", align: "left" },
      ],
      rows,
    },
  ];
  const more = file.count - rows.reduce((n, _row, i) => n + (shown[i]?.ranges.length ?? 0), 0);
  if (more > 0)
    children.push({
      kind: "text",
      nodeId: `more:${at}`,
      text: `${plural(more, "more match", "more matches")}${file.capped ? " (the per-file limit was reached)" : ""}`,
    });
  children.push({
    kind: "choice",
    nodeId: `open:${at}`,
    label: config.openLabel,
    options: rows.map((row) => ({ id: row[0] as string, label: row[0] as string })),
    selectedId: null,
  });
  if (state.replacing) {
    const picked = !state.skipped.has(file.path);
    children.push({
      kind: "button",
      nodeId: `pick:${at}`,
      label: picked ? config.includedText : config.skippedText,
    });
    const diff = input.diffs.get(file.path);
    if (diff !== undefined)
      children.push(
        input.drawnDiff
          ? { kind: "diff", nodeId: `diff:${at}`, label: file.path, text: diff }
          : { kind: "text", nodeId: `diff:${at}`, text: diff },
      );
  }
  return {
    kind: "group",
    nodeId: `file:${at}`,
    label: `${file.path} · ${plural(file.count, "match", "matches")}`.slice(0, 200),
    children,
  };
}

/** The files a page shows: at most 15 keep a frame inside the 128 nodes a view may have. */
export const pageOf = (found: Found, state: State, config: Configuration) => {
  const pages = Math.max(1, Math.ceil(found.files.length / config.filesShown));
  const page = Math.min(Math.max(0, state.page), pages - 1);
  return { page, pages, from: page * config.filesShown };
};

export function panelChildren(input: PanelInput): Node[] {
  const { config, state } = input;
  const out: Node[] = [];
  if (state.notice !== "") out.push({ kind: "text", nodeId: "notice", text: state.notice });
  out.push({
    kind: "input",
    nodeId: "query",
    label: config.searchLabel,
    value: state.query,
    maxBytes: 2000,
  });
  out.push(
    toggle("regex", config.regexLabel, state.regex, config),
    toggle("case", config.caseLabel, state.caseSensitive, config),
    toggle("word", config.wordLabel, state.wholeWord, config),
  );
  out.push(
    toggle("filters", config.filtersLabel, state.filters, config),
    toggle("replace", config.replaceToggleLabel, state.replacing, config),
  );
  if (state.filters || state.include !== "" || state.exclude !== "")
    out.push(
      {
        kind: "input",
        nodeId: "include",
        label: config.includeLabel,
        value: state.include,
        maxBytes: 800,
      },
      {
        kind: "input",
        nodeId: "exclude",
        label: config.excludeLabel,
        value: state.exclude,
        maxBytes: 800,
      },
    );
  const { found } = state;
  if (state.replacing) {
    out.push({
      kind: "input",
      nodeId: "replace",
      label: config.replaceLabel,
      value: state.replace,
      maxBytes: 2000,
    });
    const chosen = found?.files.filter((file) => !state.skipped.has(file.path)).length ?? 0;
    if (chosen > 0)
      out.push({ kind: "button", nodeId: "apply", label: `${config.applyLabel} (${chosen})` });
  }
  if (!found) return out;
  const items: { label: string; tone: Tone }[] = [
    {
      label: plural(found.matches, "match", "matches"),
      tone: found.matches === 0 ? "warning" : "success",
    },
    { label: plural(found.files.length, "file"), tone: "neutral" },
    { label: found.engine, tone: "info" },
  ];
  if (found.stopped) items.push({ label: "stopped early", tone: "warning" });
  out.push({ kind: "badges", nodeId: "counts", items });
  if (found.stopped)
    out.push({ kind: "text", nodeId: "stopped", text: `Stopped early: ${found.stopped}.` });
  if (found.matches === 0) {
    out.push({
      kind: "text",
      nodeId: "none",
      text: `No match in ${plural(found.searched, "file")}.`,
    });
    return out;
  }
  const { page, pages, from } = pageOf(found, state, config);
  const files = found.files.slice(from, from + config.filesShown);
  const share = Math.floor(FRAME_SHARE / 2 / files.length);
  files.forEach((file, i) => out.push(fileGroup(file, from + i, input, share)));
  if (pages > 1) {
    out.push({
      kind: "text",
      nodeId: "page",
      text: `Files ${from + 1}-${from + files.length} of ${found.files.length}`,
    });
    if (page > 0) out.push({ kind: "button", nodeId: "prev", label: config.prevLabel });
    if (page < pages - 1) out.push({ kind: "button", nodeId: "next", label: config.nextLabel });
  }
  return out;
}
