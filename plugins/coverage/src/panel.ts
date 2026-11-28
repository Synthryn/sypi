import { SORTS, type Configuration, type Sort } from "./config.ts";
import type { DiffCoverage } from "./diff.ts";
import type { Last } from "./jobs.ts";
import { hasLines, percent, rangeText, type FileCoverage, type Stats } from "./model.ts";
import {
  badgesNode,
  button,
  codeNode,
  group,
  progressNode,
  tableNode,
  text,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";
import { SORT_TITLES, missedOf, snippet, sorted, uncovered, type Loaded } from "./report.ts";

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly notice: string;
  readonly loaded: Loaded | undefined;
  readonly sort: Sort;
  /** The chosen file with its source (when readable). */
  readonly selected: { file: FileCoverage; source: readonly string[] | undefined } | undefined;
  /** The diff coverage, or why there is none; undefined when diff coverage is off. */
  readonly diff: DiffCoverage | string | undefined;
  readonly diffOn: boolean;
  readonly canRun: boolean;
  readonly run: Last | undefined;
  readonly now: number;
}

const ID_BYTES = 240;
const bytes = (value: string) => Buffer.byteLength(value);
const BUDGET = 56_000;

export const toneOf = (stats: Stats, config: Configuration): Tone =>
  stats.total === 0
    ? "neutral"
    : stats.covered * 100 >= config.goodPercent * stats.total
      ? "success"
      : stats.covered * 100 >= config.warnPercent * stats.total
        ? "warning"
        : "danger";

export const glyphOf = (stats: Stats, config: Configuration): string => {
  const tone = toneOf(stats, config);
  return tone === "success"
    ? config.goodGlyph
    : tone === "warning"
      ? config.okGlyph
      : tone === "danger"
        ? config.badGlyph
        : "";
};

const fill = (template: string, values: Record<string, string | number>): string =>
  Object.entries(values).reduce(
    (out, [key, value]) => out.replaceAll(`{${key}}`, String(value)),
    template,
  );

const ago = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 90
    ? `${s}s ago`
    : s < 5400
      ? `${Math.round(s / 60)}m ago`
      : s < 129600
        ? `${Math.round(s / 3600)}h ago`
        : `${Math.round(s / 86400)}d ago`;
};

/** The composer text of the ask button, the ranges cut so the button's id fits. */
export function question(file: FileCoverage, config: Configuration): string {
  const all = uncovered(file).ranges;
  const make = (ranges: string) =>
    fill(config.askTemplate, {
      file: file.path,
      ranges,
      percent: percent(file.line),
      count: missedOf(file),
    });
  const room = ID_BYTES - bytes("client:insert:");
  let keep = all.length;
  while (keep > 1 && bytes(make(rangeText(all.slice(0, keep)))) > room) keep--;
  const ranges = rangeText(all.slice(0, keep)) + (keep < all.length ? ", ..." : "");
  return make(ranges);
}

const intent = (verb: "insert" | "copy" | "edit", value: string, label: string): Node[] => {
  const nodeId = `client:${verb}:${value}`;
  return bytes(nodeId) > ID_BYTES ? [] : [button(nodeId, label)];
};

function detail(view: View, config: Configuration, drawn: Drawn): Node | undefined {
  if (!view.selected) return undefined;
  const { file, source } = view.selected;
  const where = uncovered(file);
  const facts = [
    `${glyphOf(file.line, config)} ${percent(file.line)}% · ${file.line.covered} of ${file.line.total} lines ran`.trim(),
    ...(where.known
      ? [where.ranges.length === 0 ? "Every measured line ran." : `Did not run: ${where.text}`]
      : [
          "This report holds totals only: use lcov, coverage-final.json or similar for line detail.",
        ]),
  ];
  const code =
    where.known && where.ranges.length > 0
      ? source
        ? [codeNode("context", "", excerpt(file, source, where.ranges, config), drawn)]
        : [text("nosource", "The source is not readable in the workspace.")]
      : [];
  return group("selected", file.path.slice(-100), [
    text("facts", facts.join("\n")),
    ...code,
    ...(where.ranges.length > 0
      ? intent("insert", question(file, config), "Ask the agent to write tests")
      : []),
    ...intent("edit", file.path, "Open in the editor"),
    ...intent("copy", file.path, "Copy path"),
  ]);
}

function excerpt(
  file: FileCoverage,
  source: readonly string[],
  ranges: [number, number][],
  config: Configuration,
): string {
  const out = snippet(file, source, ranges, config, config.contextLines, config.maxCodeLines);
  const more = ranges.length - out.shown;
  return more > 0
    ? `${out.text}\n… ${more} more uncovered ${more === 1 ? "range" : "ranges"}`
    : out.text;
}

function diffNodes(view: View, config: Configuration, drawn: Drawn): Node[] {
  const { diff } = view;
  if (diff === undefined) return [];
  if (typeof diff === "string") return diff === "" ? [] : [text("diff:note", diff)];
  const rows = diff.files
    .toSorted(
      (a, b) =>
        b.stats.total - b.stats.covered - (a.stats.total - a.stats.covered) ||
        a.path.localeCompare(b.path),
    )
    .slice(0, config.panelDiffFiles);
  const children: Node[] = [];
  if (rows.length === 0)
    children.push(
      text(
        "diff:none",
        diff.total.total === 0
          ? "No changed line is measured by the report."
          : "Every changed line ran.",
      ),
    );
  else
    children.push(
      tableNode(
        "diff:table",
        ["file", "changed", "percent", "did not run"],
        rows.map((file) => [
          file.path,
          `${file.stats.covered}/${file.stats.total}`,
          `${glyphOf(file.stats, config)} ${percent(file.stats)}%`.trim(),
          rangeText(file.ranges),
        ]),
        drawn,
      ),
    );
  if (diff.files.length > rows.length)
    children.push(
      text(
        "diff:more",
        `${diff.files.length - rows.length} more changed files: raise panelDiffFiles in the package settings.`,
      ),
    );
  if (diff.unmeasured.length > 0)
    children.push(
      text(
        "diff:unmeasured",
        `Not in the report: ${diff.unmeasured.slice(0, 8).join(", ")}${diff.unmeasured.length > 8 ? `, ${diff.unmeasured.length - 8} more` : ""}`,
      ),
    );
  return [group("diff", `Changed since ${diff.base}`, children)];
}

function runNode(view: View): Node[] {
  const { run } = view;
  if (!run) return [];
  const line =
    run.status === "running"
      ? `Running the coverage command (${ago(view.now - run.startedAt).replace(" ago", "")} so far); press Refresh when it ends.`
      : run.status === "exited" && run.exitCode === 0
        ? "The coverage command finished."
        : `The coverage command ${run.status === "exited" ? `exited with code ${run.exitCode}` : run.status.replace("_", " ")}.${run.tail.trim() === "" ? "" : `\n${run.tail.trim().split("\n").slice(-4).join("\n")}`}`;
  return [text("run:status", line.slice(0, 600))];
}

function build(view: View, config: Configuration, drawn: Drawn, files: number): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", view.notice.slice(0, 600)));
  const buttons = [
    ...(view.canRun && view.run?.status !== "running" ? [button("run", "Run coverage")] : []),
    button("refresh", "Refresh"),
  ];
  const { loaded } = view;
  if (!loaded) return [...out, ...runNode(view), ...buttons];
  const { line, branch, fn } = loaded.totals;
  const measures: [string, string, Stats][] = [
    ["lines", "Lines", line],
    ["branches", "Branches", branch],
    ["functions", "Functions", fn],
    ...(typeof view.diff === "object"
      ? ([["changed", "Changed lines", view.diff.total]] as [string, string, Stats][])
      : []),
  ];
  out.push(
    badgesNode(
      "summary",
      [
        { label: `${glyphOf(line, config)} ${percent(line)}%`.trim(), tone: toneOf(line, config) },
        { label: loaded.path, tone: "info" },
        { label: loaded.report.format, tone: "neutral" },
        { label: `${loaded.report.files.length} files`, tone: "neutral" },
        { label: ago(view.now - loaded.mtimeMs), tone: "neutral" },
      ],
      drawn,
    ),
    group(
      "bars",
      "Totals",
      measures
        .filter(([, , stats]) => stats.total > 0)
        .map(([id, name, stats]) =>
          progressNode(
            `bar:${id}`,
            fill(config.barLabel, {
              name,
              percent: percent(stats),
              covered: stats.covered,
              total: stats.total,
            }),
            stats.covered,
            stats.total,
            drawn,
          ),
        ),
    ),
    ...runNode(view),
    ...buttons,
  );
  const ordered = sorted(loaded.report.files, view.sort);
  const shown = ordered.slice(0, Math.min(files, config.panelFiles));
  out.push(
    tableNode(
      "files",
      ["file", "lines", "percent", "uncovered"],
      shown.map((file) => [
        file.path,
        `${file.line.covered}/${file.line.total}`,
        `${glyphOf(file.line, config)} ${percent(file.line)}%`.trim(),
        hasLines(file) || file.line.total > 0 ? String(missedOf(file)) : "",
      ]),
      drawn,
    ),
  );
  if (ordered.length > shown.length)
    out.push(
      text(
        "more",
        `${ordered.length - shown.length} more files: raise panelFiles in the package settings.`,
      ),
    );
  const picks = shown.slice(0, config.panelPicks);
  if (picks.length > 0)
    out.push(
      group(
        "pick",
        "Look at",
        picks.map((file, at) =>
          button(
            `pick:${at}`,
            `${view.selected?.file.path === file.path ? "● " : ""}${file.path.split("/").at(-1) ?? file.path}`,
          ),
        ),
      ),
    );
  const chosen = detail(view, config, drawn);
  if (chosen) out.push(chosen);
  out.push(...diffNodes(view, config, drawn));
  out.push(
    group(
      "sort",
      "Order",
      SORTS.map((mode) =>
        button(`sort:${mode}`, `${mode === view.sort ? "● " : "○ "}${SORT_TITLES[mode]}`),
      ),
    ),
    button(
      "diff:toggle",
      view.diffOn ? "Diff coverage is on: turn it off" : "Diff coverage is off: turn it on",
    ),
  );
  return out;
}

/** The panel's tree; the file table shrinks until the whole delivery fits one host frame. */
export function panelChildren(view: View, config: Configuration, drawn: Drawn): Node[] {
  let files = config.panelFiles;
  let nodes = build(view, config, drawn, files);
  while (Buffer.byteLength(JSON.stringify(nodes)) > BUDGET && files > 1) {
    files = Math.floor(files / 2);
    nodes = build(view, config, drawn, files);
  }
  return nodes;
}

/** The files `pick:<n>` buttons stand for, in button order. */
export const pickable = (loaded: Loaded, sort: Sort, config: Configuration): FileCoverage[] =>
  sorted(loaded.report.files, sort).slice(0, Math.min(config.panelFiles, config.panelPicks));
