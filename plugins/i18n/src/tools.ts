import type { PluginHostJson } from "sypi/sdk/host";
import { SYNC_MODES, VIEWS, type Configuration, type SyncMode, type View } from "./config.ts";
import { normalize } from "./discover.ts";
import { clip, rowsOf, shown } from "./panel.ts";
import type { Plan } from "./sync.ts";
import type { Scan } from "./scanner.ts";

export interface Table {
  readonly type: string;
  readonly summary: string;
  readonly count: number;
  readonly columns: string[];
  readonly rows: string[][];
  readonly truncated: boolean;
}

type Args = { [key: string]: PluginHostJson };
const args = (input: PluginHostJson, allowed: readonly string[]): Args => {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) throw new Error("Invalid input");
  return input as Args;
};
const text = (given: PluginHostJson | undefined, key: string): string => {
  if (given === undefined) return "";
  if (typeof given !== "string") throw new Error(`${key} must be text`);
  return given;
};

/** The locale a person means by `fr`, `pt_br` or `PT-br`, from those the scan found. */
export function resolveLocale(scan: Scan, given: string): string | undefined {
  const wanted = (normalize(given) ?? given).toLowerCase();
  return scan.report.locales.find((item) => item.code.toLowerCase() === wanted)?.code;
}

const known = (scan: Scan) =>
  scan.report.locales.map((item) => item.code).join(", ") || "none found";

export interface CheckInput {
  readonly locale: string;
  readonly kind: "summary" | View;
  readonly filter: string;
  readonly limit: number;
}

export function checkInput(input: PluginHostJson, config: Configuration): CheckInput {
  const given = args(input, ["locale", "kind", "filter", "limit"]);
  const kind = given["kind"] ?? "summary";
  if (
    typeof kind !== "string" ||
    (kind !== "summary" && !(VIEWS as readonly string[]).includes(kind))
  )
    throw new Error(`kind must be summary or one of ${VIEWS.join(", ")}`);
  const limit = given["limit"];
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 100");
  return {
    locale: text(given["locale"], "locale"),
    kind: kind as CheckInput["kind"],
    filter: text(given["filter"], "filter"),
    limit: Math.min(limit ?? config.toolRows, config.toolRows),
  };
}

/** `i18n.check`: the locales' completeness, or one list (missing, extra, placeholders, unused, undefined). */
export function check(scan: Scan, config: Configuration, input: CheckInput): Table {
  const { report } = scan;
  if (!report.source)
    return {
      type: "i18n",
      summary: report.problems[0] ?? "No locale files found.",
      count: 0,
      columns: ["locale"],
      rows: [],
      truncated: false,
    };
  if (input.kind === "summary") {
    const rows = report.locales
      .slice(0, input.limit)
      .map((item) => [
        item.code,
        item.name,
        `${item.percent}%`,
        String(item.total - item.done),
        String(item.extra.length),
        String(item.placeholders.length),
      ]);
    return {
      type: "i18n",
      summary: `Source ${report.source.code}: ${report.sourceKeys} keys, ${report.locales.length} other locale${report.locales.length === 1 ? "" : "s"}${
        report.codeFiles > 0
          ? `, ${report.unused.length} unused, ${report.undefinedKeys.length} undefined in code`
          : ""
      }.${scan.capped ? " (the scan hit its limits)" : ""}`,
      count: report.locales.length,
      columns: ["locale", "name", "done", "missing", "extra", "placeholders"],
      rows,
      truncated: report.locales.length > rows.length,
    };
  }
  const code = input.locale === "" ? "" : resolveLocale(scan, input.locale);
  if (input.kind !== "unused" && input.kind !== "undefined" && code === undefined)
    throw new Error(`Unknown locale ${input.locale}. Locales: ${known(scan)}.`);
  if (code === "" && input.kind !== "unused" && input.kind !== "undefined")
    throw new Error(`Name a locale: ${known(scan)}.`);
  const table = rowsOf(report, code ?? "", input.kind, input.filter, {
    ...config,
    keyWidth: 200,
    textWidth: 300,
  });
  const rows = table.rows.slice(0, input.limit);
  return {
    type: "i18n",
    summary:
      table.rows.length === 0
        ? table.empty
        : `${table.rows.length} ${input.kind}${code ? ` in ${code}` : ""}${table.rows.length > rows.length ? `, first ${rows.length} shown` : ""}.`,
    count: table.rows.length,
    columns: table.columns.map((label) => label.toLowerCase()),
    rows,
    truncated: table.rows.length > rows.length,
  };
}

export interface SyncInput {
  readonly locale: string;
  readonly mode: SyncMode | undefined;
  readonly keys: readonly string[] | undefined;
  readonly limit: number | undefined;
  readonly apply: boolean;
}

export function syncInput(input: PluginHostJson): SyncInput {
  const given = args(input, ["locale", "mode", "keys", "limit", "apply"]);
  const locale = text(given["locale"], "locale");
  if (locale === "") throw new Error("Name a locale to sync.");
  const mode = given["mode"];
  if (
    mode !== undefined &&
    (typeof mode !== "string" || !(SYNC_MODES as readonly string[]).includes(mode))
  )
    throw new Error(`mode must be one of ${SYNC_MODES.join(", ")}`);
  const keys = given["keys"];
  if (
    keys !== undefined &&
    (!Array.isArray(keys) || keys.length > 100 || keys.some((key) => typeof key !== "string"))
  )
    throw new Error("keys must be a list of up to 100 keys");
  const limit = given["limit"];
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1");
  const apply = given["apply"];
  if (apply !== undefined && typeof apply !== "boolean")
    throw new Error("apply must be true or false");
  return {
    locale,
    mode: mode as SyncMode | undefined,
    keys: keys as string[] | undefined,
    limit: limit as number | undefined,
    apply: apply ?? true,
  };
}

/** `i18n.sync`'s answer: what was proposed, and how much of it a write put in the files. */
export function syncTable(plan: Plan, written: number, rowsMax: number, notes: readonly string[]) {
  const rows = plan.items
    .slice(0, rowsMax)
    .map((item) => [
      clip(shown(item.key), 200),
      clip(item.text, 200),
      clip(item.value, 200),
      item.file,
    ]);
  const parts = [
    plan.items.length === 0
      ? `Nothing to add to ${plan.locale}.`
      : `${written > 0 ? `Added ${written}` : `Proposed ${plan.items.length}`} key${(written || plan.items.length) === 1 ? "" : "s"} for ${plan.locale} (${plan.mode}) in ${plan.changes.length} file${plan.changes.length === 1 ? "" : "s"}.`,
    ...(plan.skipped.length > 0
      ? [`${plan.skipped.length} skipped (${plan.skipped[0]?.why}).`]
      : []),
    ...(plan.remaining > 0 ? [`${plan.remaining} more missing: sync again.`] : []),
    ...notes,
  ];
  return {
    type: "i18n-sync",
    summary: parts.join(" ").slice(0, 500),
    count: plan.items.length,
    columns: ["key", "source", "value", "file"],
    rows,
    truncated: plan.items.length > rows.length,
    written,
  };
}
