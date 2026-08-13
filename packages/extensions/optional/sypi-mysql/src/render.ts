/**
 * sypi-mysql/render: the mysql tool's `ToolCardSpec`, including its glyph,
 * header target,
 * and result summary for the shared tool card.
 *
 *   ╭─ <glyph> mysql  ok  query · dev-acme · SELECT … → 42 rows ──╮
 *   ╰─ click to expand ────────────────────────────────────────────╯
 *
 * Collapsed, the header carries a count parsed from the result (rows, or
 * connections for op:connections), never the rows themselves.
 */
import {
  genericToolCard,
  legendLine,
  Picker,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";

import {
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";

// Built via fromCodePoint so this file carries no raw glyph literal (glyph gate scans characters).
const GLYPH_TOOL = String.fromCodePoint(0xf1c0); // nf-fa-database

function strField(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** The op literal off unknown tool args ("" when absent). */
export function opOf(args: unknown): string {
  return strField(args, "op") ?? "";
}

/** The connection + detail part of the target: `conn · table-or-sql`. */
export function describeCall(args: unknown): string {
  const parts: string[] = [];
  const conn = strField(args, "conn");
  if (conn !== undefined && conn !== "") parts.push(conn);
  const detail = strField(args, "table") ?? strField(args, "sql");
  if (detail !== undefined && detail !== "") parts.push(detail.replace(/\s+/g, " ").trim());
  return parts.join(" · ");
}

/** Header target after the tool name: `op · conn · sql`, or the op alone when
 * there is no connection/detail (e.g. op:connections). The shared card has no
 * separate op slot, so the op rides the target here. */
export function describeTarget(args: unknown): string {
  const op = opOf(args);
  const rest = describeCall(args);
  return rest === "" ? op : `${op} · ${rest}`;
}

/** First text block of a tool result's content, or "". */
export function resultText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") return block.text;
  }
  return "";
}

/** First non-empty line of a result, trimmed ("" when blank). */
function firstLine(text: string): string {
  for (const line of text.split("\n")) {
    if (line.trim() !== "") return line.trim();
  }
  return "";
}

/** JSON.parse that yields undefined on non-JSON — explain trees and notices
 * are plain text, so a parse failure here is expected control flow. */
function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Query/schema JSON -> row count; op:connections array -> connection count;
 * prod schema listing -> allowlisted-table count; else a line count. */
export function summarize(text: string): string {
  const parsed = tryParseJson(text);
  if (Array.isArray(parsed)) return count(parsed.length, "connection");
  if (typeof parsed === "object" && parsed !== null) {
    const record = parsed as Record<string, unknown>;
    const rowCount = record["rowCount"];
    if (typeof rowCount === "number") return count(rowCount, "row");
    const allowlisted = record["allowlistedTables"];
    if (Array.isArray(allowlisted)) return count(allowlisted.length, "allowlisted table");
  }
  const lines = text.trim() === "" ? 0 : text.trim().split("\n").length;
  return count(lines, "line");
}

/** The mysql tool's card spec: shared chrome plus the mysql glyph, target, and summary. */
export const mysqlCardSpec = genericToolCard({
  icon: GLYPH_TOOL,
  target: describeTarget,
  summarize: (view, theme): string =>
    view.isError
      ? theme.fg("error", firstLine(view.text) || "error")
      : theme.fg("success", summarize(view.text)),
});

/** Menu labels. Exported so tests select by the exact string the user sees. */
export const ADD = "+ Add connection";
export const IMPORT = "Import connections";
export const KEY_DIR = "SSH key directory";
export const PROD_TABLES = "Prod table allowlist";
export const LOCK_ALL = "Lock all prod";
export const DONE = " Done";
export const TEST = "Test connection";
export const TABLES = "List tables";
export const SET_PASSWORD = "Set password";
export const SET_SCHEMA = "Default schema";
export const SCHEMA_NONE = "(none — no default)";
export const UNLOCK = "Unlock prod for 30 min";
export const LOCK_ONE = "Lock now";
export const REMOVE = " Remove connection";
export const BACK = " Back";
export const ADD_TABLE = "+ Allow a table";
export const IMPORT_XML = "MySQL Workbench connections.xml file";
export const IMPORT_KV = "Paste JDBC url / key=value / JSON";
export const CANCEL = " Cancel";
export const ENV_DEV = "dev — agent reads freely";
export const ENV_TEST = "test — agent reads freely";
export const ENV_PROD = "prod — locked; allowlisted tables only";

export type CommandCtx = Pick<
  ExtensionContext,
  "cwd" | "hasUI" | "isProjectTrusted" | "readScopedSettings" | "ui"
>;

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 72,
  regionIdPrefix: "select-item",
};

function boardBindings(action: "open" | "select" | "pick", dismiss: "back" | "cancel" | "close") {
  return [
    {
      kind: "move",
      capability: "cursor",
      keys: [
        ["\x1b[A", -1],
        ["\x1b[B", 1],
      ],
      keyHint: "↑↓",
      pointers: ["wheel", "hover"],
      pointerHint: "wheel",
      action: "move",
    },
    {
      kind: "activate",
      capability: "commit",
      keys: [["\r", 0]],
      keyHint: "enter",
      pointers: ["click"],
      pointerHint: "click",
      action,
    },
    {
      kind: "cancel",
      capability: "dismiss",
      keys: [
        ["q", 0],
        ["\x1b", 0],
      ],
      keyHint: "q/esc",
      pointers: ["outside"],
      pointerHint: "click outside",
      action: dismiss,
    },
  ] as const satisfies Parameters<typeof legendLine>[0];
}

const MAIN_BOARD_BINDINGS = boardBindings("open", "close");
const CONNECTION_BOARD_BINDINGS = boardBindings("select", "back");
const SCHEMA_BOARD_BINDINGS = boardBindings("pick", "cancel");

export function mainBoardLegend(width: number): string {
  return legendLine(MAIN_BOARD_BINDINGS, width);
}

export function connectionBoardLegend(width: number): string {
  return legendLine(CONNECTION_BOARD_BINDINGS, width);
}

export function schemaBoardLegend(width: number): string {
  return legendLine(SCHEMA_BOARD_BINDINGS, width);
}

export const MAIN_BOARD_LEGEND = mainBoardLegend(Number.MAX_SAFE_INTEGER);
export const CONNECTION_BOARD_LEGEND = connectionBoardLegend(Number.MAX_SAFE_INTEGER);
export const SCHEMA_BOARD_LEGEND = schemaBoardLegend(Number.MAX_SAFE_INTEGER);

export type MysqlAction =
  | { readonly kind: "connection"; readonly name: string }
  | { readonly kind: "add" }
  | { readonly kind: "import" }
  | { readonly kind: "keyDir" }
  | { readonly kind: "prodTables" }
  | { readonly kind: "lockAll" }
  | { readonly kind: "done" };

export type ConnAction =
  | { readonly kind: "test" }
  | { readonly kind: "tables" }
  | { readonly kind: "setPassword" }
  | { readonly kind: "setSchema" }
  | { readonly kind: "unlock" }
  | { readonly kind: "lock" }
  | { readonly kind: "remove" }
  | { readonly kind: "back" };

interface BoardRow<A> {
  readonly item: SelectItem;
  readonly action: A;
}

export function keyDirLabel(keyDir: string | undefined): string {
  return `${KEY_DIR}: ${keyDir ?? "(not set)"}`;
}

export function mainBoardRows(
  connections: readonly { readonly value: string; readonly label: string }[],
  opts: {
    readonly hasProd: boolean;
    readonly hasActiveGrant: boolean;
    readonly keyDir: string | undefined;
  },
): BoardRow<MysqlAction>[] {
  const rows: BoardRow<MysqlAction>[] = connections.map((connection) => ({
    item: { value: connection.value, label: connection.label },
    action: { kind: "connection", name: connection.value },
  }));
  rows.push({ item: { value: ADD, label: ADD }, action: { kind: "add" } });
  rows.push({ item: { value: IMPORT, label: IMPORT }, action: { kind: "import" } });
  rows.push({
    item: { value: KEY_DIR, label: keyDirLabel(opts.keyDir) },
    action: { kind: "keyDir" },
  });
  if (opts.hasProd)
    rows.push({ item: { value: PROD_TABLES, label: PROD_TABLES }, action: { kind: "prodTables" } });
  if (opts.hasActiveGrant)
    rows.push({ item: { value: LOCK_ALL, label: LOCK_ALL }, action: { kind: "lockAll" } });
  rows.push({ item: { value: DONE, label: DONE }, action: { kind: "done" } });
  return rows;
}

export function connectionBoardRows(opts: {
  readonly isProd: boolean;
  readonly unlocked: boolean;
  readonly schemaLabel?: string | undefined;
}): BoardRow<ConnAction>[] {
  const rows: BoardRow<ConnAction>[] = [
    { item: { value: TEST, label: TEST }, action: { kind: "test" } },
    { item: { value: TABLES, label: TABLES }, action: { kind: "tables" } },
    { item: { value: SET_PASSWORD, label: SET_PASSWORD }, action: { kind: "setPassword" } },
  ];
  if (!opts.isProd)
    rows.push({
      item: { value: SET_SCHEMA, label: opts.schemaLabel ?? SET_SCHEMA },
      action: { kind: "setSchema" },
    });
  if (opts.isProd)
    rows.push(
      opts.unlocked
        ? { item: { value: LOCK_ONE, label: LOCK_ONE }, action: { kind: "lock" } }
        : { item: { value: UNLOCK, label: UNLOCK }, action: { kind: "unlock" } },
    );
  rows.push({ item: { value: REMOVE, label: REMOVE }, action: { kind: "remove" } });
  rows.push({ item: { value: BACK, label: BACK }, action: { kind: "back" } });
  return rows;
}

export function createMysqlBoard(
  rows: readonly BoardRow<MysqlAction>[],
  listTheme: SelectListTheme,
  done: (result: MysqlAction | undefined) => void,
): Picker<MysqlAction> {
  return new Picker<MysqlAction>({
    items: rows.map((row) => ({ ...row.item, value: row.action })),
    maxVisibleRows: BOARD_MAX_VISIBLE,
    theme: listTheme,
    layout: BOARD_LAYOUT,
    legend: false,
    onSelect: (selection): void => done(selection.value),
    onCancel: (): void => done(undefined),
  });
}

export function createConnectionBoard(
  rows: readonly BoardRow<ConnAction>[],
  listTheme: SelectListTheme,
  done: (result: ConnAction | undefined) => void,
): Picker<ConnAction> {
  return new Picker<ConnAction>({
    items: rows.map((row) => ({ ...row.item, value: row.action })),
    maxVisibleRows: BOARD_MAX_VISIBLE,
    theme: listTheme,
    layout: BOARD_LAYOUT,
    legend: false,
    onSelect: (selection): void => done(selection.value),
    onCancel: (): void => done(undefined),
  });
}

export function createSchemaBoard(
  values: readonly string[],
  listTheme: SelectListTheme,
  done: (result: string | undefined) => void,
): Picker<string> {
  return new Picker<string>({
    items: values.map((value) => ({ value, label: value })),
    maxVisibleRows: BOARD_MAX_VISIBLE,
    theme: listTheme,
    layout: BOARD_LAYOUT,
    legend: false,
    onSelect: (selection): void => done(selection.value),
    onCancel: (): void => done(undefined),
  });
}
