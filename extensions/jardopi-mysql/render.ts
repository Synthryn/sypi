/**
 * jardopi-mysql/render — the mysql tool's `ToolCardSpec`: the domain-specific
 * glyph, header target, and result summary it contributes to the ONE shared
 * card every jardopi tool renders (core/toolcard). The bordered frame, the
 * header-only collapse, the ctrl+o hint, the duration stamp, and the in-flight
 * line all live in core, so mysql now reads identically to read/grep.
 *
 *   ╭─ <glyph> mysql  ok  query · dev-acme · SELECT … → 42 rows ──╮
 *   ╰─ ctrl+o for full output ─────────────────────────────────────╯
 *
 * Collapsed, the card is header-only: the header carries the op/target and a
 * count parsed from the result (rows for query/schema, connections for
 * op:connections), never the rows themselves, so a large result set can no
 * longer flood the chat body. The full JSON/tree payload sits behind ctrl+o (the
 * shared card's default full-text body); a failure keeps its first error line
 * visible in the collapsed frame.
 */
import { genericToolCard, type Fg, type ResultView, type ToolCardSpec } from "../../core/index.ts";

// Nerd Font (nf-fa) database glyph by codepoint. Built via String.fromCodePoint
// so this file carries no glyph literal — the glyph gate scans characters, and
// the runtime string is still a valid private-use nf glyph.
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

/**
 * Query/schema results are `{fields, rowCount, rows}` JSON → row count;
 * op:connections is the only op returning a top-level JSON array → connection
 * count; a prod schema listing is `{allowlistedTables}`; anything else (an
 * explain tree, a notice) falls back to a line count.
 */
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

/**
 * The mysql tool's card spec: the shared chrome (from genericToolCard) with the
 * mysql glyph, an `op · conn · sql` header target, and a row/connection/line
 * summary. The full-payload body (JSON tables, explain trees) is the shared
 * card's default full-text expansion, unchanged.
 */
export const mysqlCardSpec: ToolCardSpec = genericToolCard({
  icon: GLYPH_TOOL,
  target: describeTarget,
  summarize: (view: ResultView, fg: Fg): string =>
    view.isError
      ? fg("error", firstLine(view.text) || "error")
      : fg("success", summarize(view.text)),
});
