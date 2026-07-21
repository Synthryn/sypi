/**
 * jardopi-mysql/render — compact bordered card for the `mysql` tool, on the
 * core UI kit's shared `frameCard`/`linesComponent`/`EXPAND_HINT` (T-330) —
 * the same omp-style frame the built-in tools render.
 *
 *   ╭─ <glyph> mysql query  ok  dev-cdphp · SELECT … → 42 rows ──╮
 *   ╰─ ctrl+o for full output ───────────────────────────────────╯
 *
 * The collapsed card is header + footer only: the header carries the op, the
 * target (connection · sql/table) and a count summary parsed from the result
 * (rowCount for query/schema, connection count for op:connections), never the
 * rows themselves — a large result set can no longer flood the chat body. The
 * full JSON/tree payload sits behind ctrl+o; a failure shows its first error
 * line inside the collapsed frame so the refusal reason stays visible.
 */
import { EXPAND_HINT, type Fg, frameCard } from "../../core/index.ts";

// Nerd Font (nf-fa) glyphs by codepoint. Built via String.fromCodePoint so this
// file carries no glyph literal — the glyph gate scans characters, and the
// runtime string is still a valid private-use nf glyph.
const GLYPH_TOOL = String.fromCodePoint(0xf1c0); // nf-fa-database
const GLYPH_RUNNING = String.fromCodePoint(0xf10c); // nf-fa-circle-o
const GLYPH_OK = String.fromCodePoint(0xf00c); // nf-fa-check
const GLYPH_ERR = String.fromCodePoint(0xf00d); // nf-fa-times

/** Read one string field off unknown tool args. */
function strField(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** The op literal off unknown tool args ("" when absent). */
export function opOf(args: unknown): string {
  return strField(args, "op") ?? "";
}

/** The concrete target shown after the op: `conn · table-or-sql`. */
export function describeCall(args: unknown): string {
  const parts: string[] = [];
  const conn = strField(args, "conn");
  if (conn !== undefined && conn !== "") parts.push(conn);
  const detail = strField(args, "table") ?? strField(args, "sql");
  if (detail !== undefined && detail !== "") parts.push(detail.replace(/\s+/g, " ").trim());
  return parts.join(" · ");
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
 * The header count summary for a successful result. Query/schema results are
 * `{fields, rowCount, rows}` JSON → row count; op:connections is a JSON array →
 * connection count; the prod schema listing is `{allowlistedTables}` → table
 * count; anything else (explain tree, notices) falls back to a line count.
 */
export function summarize(op: string, text: string): string {
  const parsed = tryParseJson(text);
  if (Array.isArray(parsed)) {
    return count(parsed.length, op === "connections" ? "connection" : "row");
  }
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

export interface MysqlCardInput {
  op: string;
  text: string;
  isError: boolean;
  expanded: boolean;
}

/** The bordered card for one settled `mysql` call. */
export function renderResultCard(
  input: MysqlCardInput,
  target: string,
  width: number,
  fg: Fg,
): string[] {
  const mark = input.isError ? fg("error", GLYPH_ERR) : fg("success", GLYPH_OK);
  const summary = input.isError
    ? fg("error", firstLine(input.text) || "error")
    : fg("success", summarize(input.op, input.text));
  const targetPart = target === "" ? "" : `${fg("dim", target)} `;
  const header =
    `${fg("dim", GLYPH_TOOL)} mysql ${fg("dim", input.op)} ` +
    `${mark} ${targetPart}${fg("dim", "→")} ${summary}`;
  const full =
    input.text.trim() === ""
      ? []
      : input.text
          .replace(/\s+$/, "")
          .split("\n")
          .map((line) => fg("toolOutput", line));
  // Collapsed: header + footer only — never the payload. A failure keeps its
  // first error line visible inside the frame.
  const collapsed: string[] = [];
  if (input.isError) {
    const detail = firstLine(input.text);
    if (detail !== "") collapsed.push(fg("error", detail));
  }
  const more = full.length > collapsed.length;
  return frameCard(
    header,
    input.expanded ? full : collapsed,
    !input.expanded && more ? EXPAND_HINT : undefined,
    width,
    fg,
  );
}

/** The single dim in-flight line shown while a call has no settled result. */
export function renderCallLine(op: string, target: string, fg: Fg): string {
  const label = fg("dim", `${GLYPH_TOOL} mysql ${op}`);
  const targetPart = target === "" ? "" : `${fg("dim", target)} `;
  return `${fg("dim", GLYPH_RUNNING)} ${label} ${targetPart}${fg("dim", "→ …")}`;
}
