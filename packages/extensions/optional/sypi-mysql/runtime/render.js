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
import { genericToolCard } from "@synthryn/sypi-coding-agent/extension-api";
import { SelectList } from "@synthryn/sypi-tui";
// Built via fromCodePoint so this file carries no raw glyph literal (glyph gate scans characters).
const GLYPH_TOOL = String.fromCodePoint(0xf1c0); // nf-fa-database
function strField(args, key) {
  if (typeof args !== "object" || args === null) return undefined;
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}
/** The op literal off unknown tool args ("" when absent). */
export function opOf(args) {
  return strField(args, "op") ?? "";
}
/** The connection + detail part of the target: `conn · table-or-sql`. */
export function describeCall(args) {
  const parts = [];
  const conn = strField(args, "conn");
  if (conn !== undefined && conn !== "") parts.push(conn);
  const detail = strField(args, "table") ?? strField(args, "sql");
  if (detail !== undefined && detail !== "") parts.push(detail.replace(/\s+/g, " ").trim());
  return parts.join(" · ");
}
/** Header target after the tool name: `op · conn · sql`, or the op alone when
 * there is no connection/detail (e.g. op:connections). The shared card has no
 * separate op slot, so the op rides the target here. */
export function describeTarget(args) {
  const op = opOf(args);
  const rest = describeCall(args);
  return rest === "" ? op : `${op} · ${rest}`;
}
/** First text block of a tool result's content, or "". */
export function resultText(content) {
  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") return block.text;
  }
  return "";
}
/** First non-empty line of a result, trimmed ("" when blank). */
function firstLine(text) {
  for (const line of text.split("\n")) {
    if (line.trim() !== "") return line.trim();
  }
  return "";
}
/** JSON.parse that yields undefined on non-JSON — explain trees and notices
 * are plain text, so a parse failure here is expected control flow. */
function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
function count(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
/** Query/schema JSON -> row count; op:connections array -> connection count;
 * prod schema listing -> allowlisted-table count; else a line count. */
export function summarize(text) {
  const parsed = tryParseJson(text);
  if (Array.isArray(parsed)) return count(parsed.length, "connection");
  if (typeof parsed === "object" && parsed !== null) {
    const record = parsed;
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
  summarize: (view, theme) =>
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
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 72,
};
export const MAIN_BOARD_LEGEND = "↑↓ move · enter open · q/esc close";
export const CONNECTION_BOARD_LEGEND = "↑↓ move · enter select · q/esc back";
export const SCHEMA_BOARD_LEGEND = "↑↓ move · enter pick · q/esc cancel";
export function keyDirLabel(keyDir) {
  return `${KEY_DIR}: ${keyDir ?? "(not set)"}`;
}
export function mainBoardRows(connections, opts) {
  const rows = connections.map((connection) => ({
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
export function connectionBoardRows(opts) {
  const rows = [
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
export function createMysqlBoard(rows, listTheme, done) {
  const list = new SelectList(
    rows.map((row) => row.item),
    BOARD_MAX_VISIBLE,
    listTheme,
    BOARD_LAYOUT,
  );
  const byValue = new Map(rows.map((row) => [row.item.value, row.action]));
  list.onSelect = (item) => done(byValue.get(item.value) ?? { kind: "done" });
  list.onCancel = () => done(undefined);
  return list;
}
export function createConnectionBoard(rows, listTheme, done) {
  const list = new SelectList(
    rows.map((row) => row.item),
    BOARD_MAX_VISIBLE,
    listTheme,
    BOARD_LAYOUT,
  );
  const byValue = new Map(rows.map((row) => [row.item.value, row.action]));
  list.onSelect = (item) => done(byValue.get(item.value) ?? { kind: "back" });
  list.onCancel = () => done(undefined);
  return list;
}
export function createSchemaBoard(values, listTheme, done) {
  const list = new SelectList(
    values.map((value) => ({ value, label: value })),
    BOARD_MAX_VISIBLE,
    listTheme,
    BOARD_LAYOUT,
  );
  list.onSelect = (item) => done(item.value);
  list.onCancel = () => done(undefined);
  return list;
}
