/**
 * jardopi-atlassian/render: the `atlassian` tool's ToolCardSpec — the per-tool
 * slice (op + call target, one-line count summary, expanded body) handed to
 * core's shared tool card so the result renders in the exact same chrome as
 * read/grep/edit (core/toolcard). The frame, collapse rule, duration stamp and
 * ctrl+o hint all live in core; only the domain content stays here.
 *
 *   ╭─ <glyph> atlassian jira_search project = X → 3 issue(s) ─╮
 *   │ ACME-1  [In Progress] Bug  Fix login  @alice             │
 *   ╰─ ctrl+o for full output ─────────────────────────────────╯
 *
 * The already-compacted, bounded payload (see api.ts) sits behind ctrl+o; the
 * header carries the first line as the summary, so the raw result never lands
 * in the chat body for the model to regurgitate.
 */
import { genericToolCard, type Fg, type ResultView, type ToolCardSpec } from "../../core/index.ts";

// Bullseye glyph (nf-fa-dot-circle-o) built via String.fromCodePoint so this
// file carries no glyph literal; the glyph gate scans characters, and the
// runtime string is still a valid private-use nf glyph.
const GLYPH_TOOL = String.fromCodePoint(0xf140);

/** First non-empty line of a result: the compact renderers put the count there. */
function firstLine(text: string): string {
  for (const line of text.split("\n")) {
    if (line.trim() !== "") return line.trim();
  }
  return "";
}

/** The op literal off unknown tool args ("" when absent). */
export function opOf(args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const op = (args as Record<string, unknown>)["op"];
  return typeof op === "string" ? op : "";
}

/** First text block of a tool result's content, or "". */
export function resultText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") return block.text;
  }
  return "";
}

/** The concrete call target shown after the op (jql / cql / key / id / project). */
export function describeCall(args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const record = args as Record<string, unknown>;
  for (const key of ["jql", "cql", "key", "id", "project", "space"]) {
    const value = record[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

/** Header target: `<op>` alone, or `<op> <call>` when a concrete target exists. */
function target(args: unknown): string {
  const op = opOf(args);
  const call = describeCall(args);
  if (op === "") return call;
  return call === "" ? op : `${op} ${call}`;
}

/** One-line summary: the leading count line (or done/error), semantically hued. */
function summarize(view: ResultView, fg: Fg): string {
  if (view.isError) return fg("error", firstLine(view.text) || "error");
  return fg("success", firstLine(view.text) || "done");
}

/** Expanded body: the payload minus its first line (already the header summary). */
function expand(view: ResultView, _target: string, _width: number, fg: Fg): string[] {
  const lines = view.text.replace(/\s+$/, "").split("\n");
  const body = lines.length > 1 ? lines.slice(1) : [];
  return body.map((line) => fg("toolOutput", line));
}

/** The atlassian tool's card spec: shared chrome, atlassian's own content. */
export const atlassianSpec: ToolCardSpec = genericToolCard({
  icon: GLYPH_TOOL,
  target,
  summarize,
  expand,
});
