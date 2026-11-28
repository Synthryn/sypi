import { basename } from "node:path";
import type { Report } from "./compare.ts";
import { VIEWS, type Configuration, type View } from "./config.ts";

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
  | { kind: "progress"; nodeId: string; label: string; value: number; max: number }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" | "right" | "center" }[];
      rows: string[][];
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

export const FILTER_BYTES = 128;
/** A node id is at most 256 bytes. */
const ID_BYTES = 240;

export const clip = (value: string, limit: number) => {
  const flat = value.replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};
/** A gettext key joins its context and message with U+0004. */
export const shown = (key: string) => key.replace("\u0004", " | ");

/** The tone of a completeness percentage, by the status thresholds. */
export function toneOf(percent: number, config: Configuration): Tone {
  if (config.statusDangerBelow > 0 && percent < config.statusDangerBelow) return "danger";
  if (config.statusWarnBelow > 0 && percent < config.statusWarnBelow) return "warning";
  return "success";
}

export function fill(template: string, values: Readonly<Record<string, string | number>>) {
  return template.replace(/\{(\w+)\}/gu, (all, name: string) => String(values[name] ?? all));
}

interface Rows {
  readonly columns: string[];
  readonly rows: string[][];
  readonly empty: string;
}

/** The rows of one view for a locale, narrowed by the text filter. */
export function rowsOf(
  report: Report,
  code: string,
  view: View,
  filter: string,
  config: Configuration,
): Rows {
  const locale = report.locales.find((item) => item.code === code);
  const needle = filter.toLowerCase();
  const keep = (...cells: string[]) =>
    needle === "" || cells.join(" ").toLowerCase().includes(needle);
  const key = (value: string) => clip(shown(value), config.keyWidth);
  const text = (value: string) => clip(value, config.textWidth);
  switch (view) {
    case "missing":
      return {
        columns: ["Key", "Source text"],
        rows: (locale?.missing ?? [])
          .filter((item) => keep(item.key, item.text))
          .map((item) => [key(item.key), text(item.text)]),
        empty: "Nothing is missing.",
      };
    case "extra":
      return {
        columns: ["Key", "Value"],
        rows: (locale?.extra ?? [])
          .filter((item) => keep(item.key, item.text))
          .map((item) => [key(item.key), text(item.text)]),
        empty: "No key the source locale lacks.",
      };
    case "placeholders":
      return {
        columns: ["Key", "Source has", "Translation has"],
        rows: (locale?.placeholders ?? [])
          .filter((item) => keep(item.key, item.source, item.target))
          .map((item) => [key(item.key), text(item.source), text(item.target)]),
        empty: "Every placeholder matches.",
      };
    case "unused":
      return {
        columns: ["Key", "Source text"],
        rows: report.unused
          .filter((item) => keep(item.key, item.text))
          .map((item) => [key(item.key), text(item.text)]),
        empty:
          report.codeFiles === 0
            ? "No code files were read."
            : "Every source key is used in the code.",
      };
    case "undefined":
      return {
        columns: ["Key", "Used at"],
        rows: report.undefinedKeys
          .filter((item) => keep(item.key, item.path))
          .map((item) => [key(item.key), text(`${item.path}:${item.line}`)]),
        empty:
          report.codeFiles === 0
            ? "No code files were read."
            : "Every key the code uses is defined.",
      };
  }
}

const COUNTS: Readonly<Record<View, (report: Report, code: string) => number>> = {
  missing: (report, code) => report.locales.find((item) => item.code === code)?.missing.length ?? 0,
  extra: (report, code) => report.locales.find((item) => item.code === code)?.extra.length ?? 0,
  placeholders: (report, code) =>
    report.locales.find((item) => item.code === code)?.placeholders.length ?? 0,
  unused: (report) => report.unused.length,
  undefined: (report) => report.undefinedKeys.length,
};
const TITLES: Readonly<Record<View, string>> = {
  missing: "Missing",
  extra: "Extra",
  placeholders: "Placeholders",
  unused: "Unused",
  undefined: "Undefined",
};

/** The message the translate button puts in the composer, or undefined when it cannot fit a node id. */
export const translatePrompt = (code: string) => {
  const text = `/i18n sync ${code} translate`;
  return Buffer.byteLength(`client:insert:${text}`) <= ID_BYTES ? text : undefined;
};

export interface PanelInput {
  readonly config: Configuration;
  readonly report: Report;
  readonly locale: string;
  readonly view: View;
  readonly filter: string;
  readonly offset: number;
  readonly capped: boolean;
  readonly notice: string;
}

export function panelChildren(input: PanelInput): Node[] {
  const { config, report, view, filter } = input;
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  for (const [at, problem] of report.problems.slice(0, 3).entries())
    out.push({ kind: "text", nodeId: `problem:${at}`, text: clip(problem, 200) });
  if (!report.source || report.locales.length === 0) {
    out.push({
      kind: "text",
      nodeId: "empty",
      text: report.source
        ? `Only the source locale ${report.source.code} has files; add another locale to compare against it.`
        : "No locale files found. Files in a locales, i18n, lang or messages folder (json, yaml, po, properties) are read; the extraFiles setting adds more.",
    });
    out.push({ kind: "button", nodeId: "refresh", label: config.rescanLabel });
    return out;
  }
  const locales = report.locales;
  const code = locales.some((item) => item.code === input.locale)
    ? input.locale
    : (locales[0]?.code ?? "");
  const current = locales.find((item) => item.code === code);
  out.push({
    kind: "badges",
    nodeId: "counts",
    items: [
      { label: `${report.source.code} source · ${report.sourceKeys} keys`, tone: "info" },
      { label: `${locales.length} locale${locales.length === 1 ? "" : "s"}`, tone: "neutral" },
      ...(config.checkUnused && report.codeFiles > 0 && report.unused.length > 0
        ? [{ label: `${report.unused.length} unused`, tone: "warning" as const }]
        : []),
      ...(config.checkUndefined && report.undefinedKeys.length > 0
        ? [{ label: `${report.undefinedKeys.length} undefined`, tone: "danger" as const }]
        : []),
    ],
  });
  out.push({
    kind: "group",
    nodeId: "locales",
    label: "Completeness",
    children: locales.slice(0, config.localesShown).map((item) => ({
      kind: "progress" as const,
      nodeId: `bar:${item.code}`,
      label: clip(
        fill(config.barLabel, {
          code: item.code,
          name: item.name,
          percent: item.percent,
          done: item.done,
          total: item.total,
          missing: item.total - item.done,
        }),
        120,
      ),
      value: item.done,
      max: Math.max(1, item.total),
    })),
  });
  out.push({
    kind: "choice",
    nodeId: "locale",
    label: "Locale",
    options: locales
      .slice(0, config.localesShown)
      .map((item) => ({ id: item.code, label: `${item.code} ${item.percent}%` })),
    selectedId: code,
  });
  const views = VIEWS.filter(
    (name) =>
      (name !== "extra" || config.checkExtra) &&
      (name !== "placeholders" || config.checkPlaceholders) &&
      (name !== "unused" || config.checkUnused) &&
      (name !== "undefined" || config.checkUndefined),
  );
  const active = views.includes(view) ? view : "missing";
  out.push({
    kind: "choice",
    nodeId: "view",
    label: "Show",
    options: views.map((name) => ({
      id: name,
      label: `${TITLES[name]} (${COUNTS[name](report, code)})`,
    })),
    selectedId: active,
  });
  out.push({
    kind: "input",
    nodeId: "filter",
    label: "Filter",
    value: filter,
    maxBytes: FILTER_BYTES,
  });
  const table = rowsOf(report, code, active, filter, config);
  const offset = Math.min(input.offset, Math.max(0, table.rows.length - 1));
  const page = table.rows.slice(offset, offset + config.rowsShown);
  out.push({
    kind: "text",
    nodeId: "summary",
    text:
      table.rows.length === 0
        ? filter === ""
          ? table.empty
          : "Nothing matches the filter."
        : `${table.rows.length} ${TITLES[active].toLowerCase()}${
            table.rows.length > page.length ? `, showing ${offset + 1}-${offset + page.length}` : ""
          }${input.capped ? ". The scan hit its limits: raise them in the settings." : ""}`,
  });
  if (page.length > 0)
    out.push({
      kind: "table",
      nodeId: "rows",
      columns: table.columns.map((label) => ({ label, align: "left" as const })),
      rows: page,
    });
  if (offset > 0) out.push({ kind: "button", nodeId: "prev", label: "Previous" });
  if (offset + page.length < table.rows.length)
    out.push({ kind: "button", nodeId: "next", label: "Next" });
  const missing = current?.missing.length ?? 0;
  if (missing > 0) {
    out.push({
      kind: "button",
      nodeId: "sync",
      label: `${config.syncLabel} (${missing}) · ${code}`,
    });
    const prompt = translatePrompt(code);
    if (prompt !== undefined)
      out.push({ kind: "button", nodeId: `client:insert:${prompt}`, label: config.translateLabel });
  }
  for (const file of (current?.files ?? []).slice(0, 2))
    out.push({
      kind: "button",
      nodeId: `open:${file}`,
      label: `${config.openLabel} ${basename(file)}`,
    });
  out.push({ kind: "button", nodeId: "refresh", label: config.rescanLabel });
  return out;
}
