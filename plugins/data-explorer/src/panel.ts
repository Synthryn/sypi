import type { Configuration } from "./config.ts";
import type { Dataset } from "./dataset.ts";
import type { Cell, Kind } from "./infer.ts";
import { clip, plural, shown, type Node, type Tone } from "./nodes.ts";
import type { Answer, Sort, Statistics } from "./query.ts";
import { treeChildren, type TreeState } from "./panel-tree.ts";

export type View = "table" | "columns" | "tree";

/** What one session's panel holds. */
export interface State extends TreeState {
  data: Dataset | undefined;
  /** Data files found in the workspace, for the picker. */
  files: string[];
  view: View;
  filter: string;
  sort: Sort | undefined;
  /** Row page and first shown column of the table; first shown column of the columns view. */
  page: number;
  colStart: number;
  detail: number;
  answer: Answer | undefined;
  stats: Statistics | undefined;
  notice: string;
}

const NUMERIC: readonly Kind[] = ["integer", "number"];
const KIND_NAMES: Readonly<Record<Kind, string>> = {
  integer: "int",
  number: "number",
  boolean: "bool",
  date: "date",
  string: "text",
};

const countText = (n: number, capped: boolean) =>
  `${n.toLocaleString("en-US")}${capped ? "+" : ""}`;

const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const choice = (
  nodeId: string,
  label: string,
  options: { id: string; label: string }[],
  selectedId: string | null,
): Node => ({ kind: "choice", nodeId, label, options, selectedId });

export const pagesOf = (answer: Answer, config: Configuration) =>
  Math.max(1, Math.ceil(answer.matches / config.pageRows));

function sortControls(state: State, config: Configuration, data: Dataset): Node[] {
  const options = [
    { id: "-1", label: config.noSortText },
    ...data.schema.columns.map((name, i) => ({ id: String(i), label: clip(name, 40) })),
  ];
  const out = [choice("sort", config.sortLabel, options, String(state.sort?.column ?? -1))];
  if (state.sort)
    out.push(button("sort:direction", state.sort.descending ? config.descText : config.ascText));
  return out;
}

function tableNode(state: State, config: Configuration, data: Dataset, answer: Answer): Node {
  const { columns, kinds } = data.schema;
  const from = Math.min(state.colStart, Math.max(0, columns.length - 1));
  const picked = columns.map((_, i) => i).slice(from, from + config.maxColumns);
  return {
    kind: "table",
    nodeId: "rows",
    columns: picked.map((c) => ({
      label: clip(
        config.showTypes
          ? `${columns[c]} · ${KIND_NAMES[kinds[c] ?? "string"]}`
          : String(columns[c]),
        60,
      ),
      align: NUMERIC.includes(kinds[c] ?? "string") ? "right" : "left",
    })),
    rows: answer.rows.map((row) => picked.map((c) => shown(row[c] as Cell | undefined, config))),
  };
}

function pager(state: State, config: Configuration, data: Dataset, answer: Answer): Node[] {
  const out: Node[] = [];
  const pages = pagesOf(answer, config);
  const first = answer.matches === 0 ? 0 : state.page * config.pageRows + 1;
  const last = Math.min(answer.matches, (state.page + 1) * config.pageRows);
  out.push({
    kind: "text",
    nodeId: "range",
    text: `Rows ${first.toLocaleString("en-US")}-${last.toLocaleString("en-US")} of ${answer.matches.toLocaleString("en-US")}${answer.cut ? "+" : ""}`,
  });
  if (answer.windowEnded)
    out.push({
      kind: "text",
      nodeId: "window",
      text: "A sorted view reaches only its first rows: filter to narrow it.",
    });
  if (state.page > 0) out.push(button("prev", config.prevLabel));
  if (state.page < pages - 1) out.push(button("next", config.nextLabel));
  if (state.colStart > 0) out.push(button("columns:prev", config.prevColumnsLabel));
  if (state.colStart + config.maxColumns < data.schema.columns.length)
    out.push(button("columns:next", config.nextColumnsLabel));
  return out;
}

function tableChildren(state: State, config: Configuration, data: Dataset): Node[] {
  const out: Node[] = [
    {
      kind: "input",
      nodeId: "filter",
      label: config.filterLabel,
      value: state.filter,
      maxBytes: 1000,
    },
  ];
  const { answer } = state;
  if (answer?.matches === 0)
    out.push({
      kind: "text",
      nodeId: "none",
      text: `No row matches in ${plural(answer.scanned, "row")}.`,
    });
  else if (answer)
    out.push(tableNode(state, config, data, answer), ...pager(state, config, data, answer));
  if (answer && answer.matches > 0)
    out.push(
      button("export:csv", config.exportCsvLabel),
      button("export:json", config.exportJsonLabel),
    );
  out.push(...sortControls(state, config, data));
  return out;
}

function columnsChildren(state: State, config: Configuration, data: Dataset): Node[] {
  const { stats } = state;
  if (!stats)
    return [{ kind: "text", nodeId: "nostats", text: "Statistics are not computed yet." }];
  const { columns, kinds } = data.schema;
  const from = Math.min(state.colStart, Math.max(0, columns.length - 1));
  const picked = columns.map((_, i) => i).slice(from, from + config.pageRows);
  const out: Node[] = [
    {
      kind: "table",
      nodeId: "stats",
      columns: [
        { label: "Column", align: "left" },
        { label: "Type", align: "left" },
        { label: "Count", align: "right" },
        { label: "Nulls", align: "right" },
        { label: "Distinct", align: "right" },
        { label: "Min", align: "left" },
        { label: "Max", align: "left" },
      ],
      rows: picked.map((c) => {
        const stat = stats.columns[c];
        return [
          clip(String(columns[c]), 40),
          KIND_NAMES[kinds[c] ?? "string"],
          String((stat?.count ?? 0) - (stat?.nulls ?? 0)),
          String(stat?.nulls ?? 0),
          countText(stat?.distinct ?? 0, stat?.capped ?? false),
          shown(stat?.min, config, 20),
          shown(stat?.max, config, 20),
        ];
      }),
    },
  ];
  const picks = picked.map((c) => ({ id: String(c), label: clip(String(columns[c]), 40) }));
  out.push(choice("detail", config.detailsLabel, picks, String(state.detail)));
  const top = stats.columns[state.detail]?.top ?? [];
  if (top.length > 0)
    out.push({
      kind: "table",
      nodeId: "top",
      columns: [
        { label: `Top values · ${columns[state.detail] ?? ""}`, align: "left" },
        { label: "Rows", align: "right" },
      ],
      rows: top.map((entry) => [shown(entry.value, config), String(entry.count)]),
    });
  if (from > 0) out.push(button("columns:prev", config.prevColumnsLabel));
  if (from + config.pageRows < columns.length)
    out.push(button("columns:next", config.nextColumnsLabel));
  return out;
}

export function panelChildren(state: State, config: Configuration): Node[] {
  const out: Node[] = [];
  if (state.notice !== "") out.push({ kind: "text", nodeId: "notice", text: state.notice });
  if (state.files.length > 0)
    out.push(
      choice(
        "file",
        config.fileLabel,
        state.files.map((file, i) => ({ id: String(i), label: clip(file, 80) })),
        String(state.files.indexOf(state.data?.file ?? "")),
      ),
    );
  const { data } = state;
  if (!data) return out;
  const items: { label: string; tone: Tone }[] = [
    { label: data.format.toUpperCase(), tone: "info" },
    ...(data.schema.columns.length > 0
      ? [{ label: plural(data.schema.columns.length, "column"), tone: "neutral" as const }]
      : []),
  ];
  if (state.answer)
    items.push({
      label: plural(state.answer.matches, "match", "matches"),
      tone: state.answer.matches === 0 ? "warning" : "success",
    });
  if (state.answer?.cut) items.push({ label: "scan cut", tone: "warning" });
  out.push({
    kind: "text",
    nodeId: "title",
    text: `${data.file}${data.table ? ` · ${data.table}` : ""}`,
  });
  out.push({ kind: "badges", nodeId: "counts", items });
  if (data.note !== "") out.push({ kind: "text", nodeId: "note", text: data.note });
  if (data.tables.length > 1)
    out.push(
      choice(
        "table",
        config.tablePickLabel,
        data.tables.map((name) => ({ id: name, label: clip(name, 60) })),
        data.table ?? null,
      ),
    );
  const views: { id: View; label: string }[] = [];
  if (data.schema.columns.length > 0)
    views.push(
      { id: "table", label: config.tableLabel },
      { id: "columns", label: config.columnsLabel },
    );
  if (data.hasValue) views.push({ id: "tree", label: config.treeLabel });
  out.push(choice("view", "View", views, state.view));
  if (state.view === "table" && data.schema.columns.length > 0)
    out.push(...tableChildren(state, config, data));
  else if (state.view === "columns" && data.schema.columns.length > 0)
    out.push(...columnsChildren(state, config, data));
  else if (state.view === "tree" && data.hasValue) out.push(...treeChildren(state, config, data));
  return out;
}
