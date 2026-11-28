import type { Entry, Report } from "./analyze.ts";
import type { Bar } from "./chart.ts";
import { CHARTS, type Chart, type Configuration } from "./config.ts";
import { badgesNode, clientId, tableNode, type Drawn, type Node, type Tone } from "./nodes.ts";
import { hotspots, languageRows, percent, toneOf, totals, worstFirst } from "./rank.ts";
import { windowNote } from "./text.ts";

/** What the person has chosen in the panel; one per session. Unset fields follow the settings. */
export interface View {
  file: string;
  language: string | undefined;
  days: number | undefined;
  chart: Chart | undefined;
}

export const newView = (): View => ({
  file: "",
  language: undefined,
  days: undefined,
  chart: undefined,
});

/** What the panel draws, read from the workspace. */
export interface Shown {
  /** Every measured file, and only those of the chosen language. */
  readonly all: Report;
  readonly report: Report;
  readonly selected: Entry | undefined;
  readonly days: number;
  readonly chart: Chart;
  readonly bars: readonly Bar[];
  /** The chart picture, when one was drawn. */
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

const refresh: Node = { kind: "button", nodeId: "refresh", label: "Refresh" };
const CHART_LABELS: Readonly<Record<Chart, string>> = {
  hotspots: "Hotspots",
  languages: "Languages",
  complexity: "Complex functions",
};

function summary(input: PanelInput, shown: Shown): Node {
  const { config } = input;
  const sum = totals(shown.report);
  const spots = hotspots(shown.report).length;
  const items: { label: string; tone: Tone }[] = [
    { label: `${sum.files} files`, tone: "neutral" },
    { label: `${sum.code} lines of code`, tone: "neutral" },
    { label: `${percent(sum.comment, sum.code + sum.comment)} comments`, tone: "neutral" },
    { label: `${sum.functions} functions`, tone: "neutral" },
    { label: `highest complexity ${sum.peak}`, tone: toneOf(sum.peak, config) },
    shown.report.churn === undefined
      ? { label: "no git history", tone: "warning" }
      : {
          label: `${spots} hotspot${spots === 1 ? "" : "s"}`,
          tone: spots === 0 ? "success" : "warning",
        },
    { label: `last ${shown.days} days`, tone: "info" },
  ];
  if (shown.all.capped) items.push({ label: `first ${config.maxFiles} files`, tone: "warning" });
  if (shown.all.skipped > 0) items.push({ label: `${shown.all.skipped} skipped`, tone: "warning" });
  return badgesNode("summary", items, input.drawn);
}

function chartGroup(input: PanelInput, shown: Shown): Node {
  const children: Node[] = [
    {
      kind: "choice",
      nodeId: "chart",
      label: "Chart",
      options: CHARTS.map((id) => ({ id, label: CHART_LABELS[id] })),
      selectedId: shown.chart,
    },
  ];
  if (shown.bars.length === 0)
    children.push({
      kind: "text",
      nodeId: "chart-none",
      text:
        shown.chart === "hotspots"
          ? "No hotspots: nothing complex changed in the window."
          : "Nothing to chart.",
    });
  else if (shown.picture !== undefined && input.drawn.image)
    children.push({
      kind: "image",
      nodeId: "image",
      path: shown.picture,
      alt: `${CHART_LABELS[shown.chart]} bar chart`,
    });
  else
    children.push(
      tableNode(
        "chart-table",
        ["Name", "Value"],
        shown.bars.map((bar) => [bar.label, bar.text]),
        input.drawn,
        [1],
      ),
    );
  return { kind: "group", nodeId: "chart-group", label: CHART_LABELS[shown.chart], children };
}

function languageGroup(input: PanelInput, shown: Shown): Node {
  const rows = languageRows(shown.report).slice(0, input.config.languageRows);
  return {
    kind: "group",
    nodeId: "languages-group",
    label: "Languages",
    children: [
      tableNode(
        "languages",
        ["Language", "Files", "Code", "Comment", "Blank", "Functions", "Peak"],
        rows.map((row) => [
          row.name,
          String(row.files),
          String(row.code),
          String(row.comment),
          String(row.blank),
          String(row.functions),
          row.functions === 0 ? "" : String(row.peak),
        ]),
        input.drawn,
        [1, 2, 3, 4, 5, 6],
      ),
    ],
  };
}

function hotspotGroup(input: PanelInput, shown: Shown): Node {
  const { config } = input;
  const spots = hotspots(shown.report).slice(0, config.topRows);
  const children: Node[] = [
    { kind: "text", nodeId: "window", text: windowNote(shown.report, config) },
  ];
  if (spots.length > 0)
    children.push(
      tableNode(
        "hotspots",
        ["File", "Complexity", "Commits", "Lines changed", "Score"],
        spots.map((entry) => [
          entry.path,
          String(config.complexity === "max" ? entry.peak : entry.total),
          String(entry.commits),
          String(entry.changed),
          String(entry.score),
        ]),
        input.drawn,
        [1, 2, 3, 4],
      ),
    );
  return {
    kind: "group",
    nodeId: "hotspots-group",
    label: shown.report.churn === undefined ? "Most complex files" : "Hotspots",
    children,
  };
}

const fill = (template: string, values: Readonly<Record<string, string | number>>) =>
  template.replace(/\{(\w+)\}/gu, (whole, key: string) => String(values[key] ?? whole));

/** The chosen file: its numbers, its functions by complexity, and what to do about them. */
function detailGroup(input: PanelInput, shown: Shown, entry: Entry): Node {
  const { config } = input;
  const functions = worstFirst(entry);
  const facts = [
    `${entry.code} code, ${entry.comment} comment, ${entry.blank} blank lines · ${entry.functions.length} functions, highest complexity ${entry.peak}`,
    shown.report.churn === undefined
      ? "No git history here."
      : `${entry.commits} commits, ${entry.changed} lines changed in the last ${shown.days} days · hotspot score ${entry.score}`,
  ];
  const children: Node[] = [{ kind: "text", nodeId: "facts", text: facts.join("\n") }];
  if (functions.length > 0)
    children.push(
      tableNode(
        "functions",
        ["Function", "Lines", "Complexity"],
        functions
          .slice(0, config.functionRows)
          .map((fn) => [fn.name, `${fn.line}-${fn.end}`, String(fn.complexity)]),
        input.drawn,
        [1, 2],
      ),
    );
  else
    children.push({
      kind: "text",
      nodeId: "no-functions",
      text: "No function estimate for this file: only TypeScript, JavaScript, Python, Go and Rust have one.",
    });
  const buttons: Node[] = [];
  const openFile = `client:edit:${entry.path}`;
  if (Buffer.byteLength(openFile) <= 250)
    buttons.push({ kind: "button", nodeId: openFile, label: config.openFileLabel });
  for (const fn of functions.slice(0, config.openButtons)) {
    const id = `client:edit:${entry.path}:${fn.line}`;
    if (Buffer.byteLength(id) <= 250)
      buttons.push({
        kind: "button",
        nodeId: id,
        label: fill(config.openFunctionLabel, { function: fn.name, line: fn.line }).slice(0, 200),
      });
  }
  const worst = functions[0];
  if (worst !== undefined)
    buttons.push({
      kind: "button",
      nodeId: clientId(
        "insert",
        fill(config.refactorPrompt, {
          file: entry.path,
          function: worst.name,
          line: worst.line,
          complexity: worst.complexity,
        }),
      ),
      label: config.refactorLabel,
    });
  buttons.push({ kind: "button", nodeId: clientId("copy", entry.path), label: config.copyLabel });
  return {
    kind: "group",
    nodeId: "detail",
    label: entry.path.slice(-100),
    children: [...children, ...buttons],
  };
}

const DAYS = [7, 30, 90, 180, 365];

function filters(input: PanelInput, shown: Shown): Node {
  const { view, config } = input;
  const spots = hotspots(shown.report).slice(0, config.topRows);
  const days = [...new Set([...DAYS, shown.days])].toSorted((a, b) => a - b);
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
      ...(spots.length > 0
        ? [
            {
              kind: "choice" as const,
              nodeId: "pick",
              label: "Pick a hotspot",
              options: spots.map((entry, at) => ({
                id: `p${at}`,
                label: `${entry.score}  ${entry.path}`.slice(0, 200),
              })),
              selectedId: null,
            },
          ]
        : []),
      {
        kind: "choice",
        nodeId: "language",
        label: "Language",
        options: [
          { id: "all", label: "All" },
          ...languageRows(shown.all).map((row) => ({ id: row.id, label: row.name })),
        ],
        selectedId: view.language ?? "all",
      },
      {
        kind: "choice",
        nodeId: "days",
        label: "Churn window",
        options: days.map((day) => ({ id: String(day), label: `${day} days` })),
        selectedId: String(shown.days),
      },
    ],
  };
}

export function panelChildren(input: PanelInput): Node[] {
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  const { shown } = input;
  if (shown === undefined) return [...out, refresh];
  out.push(summary(input, shown));
  if (shown.report.entries.length === 0) {
    out.push({
      kind: "text",
      nodeId: "none",
      text: "No source files found: check the languages, include and exclude settings.",
    });
    return [...out, filters(input, shown), refresh];
  }
  out.push(chartGroup(input, shown), hotspotGroup(input, shown), languageGroup(input, shown));
  if (shown.selected !== undefined) out.push(detailGroup(input, shown, shown.selected));
  out.push(filters(input, shown), refresh);
  return out;
}
