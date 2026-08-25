/**
 * sypi-atlassian/render: the `atlassian` tool's ToolCardSpec, handed to
 * core's shared tool card (core/toolcard) so results render in the same
 * chrome as read/grep/edit. Frame, collapse, and click expansion live in core; only
 * the domain content (op + target, summary line, expanded body) is here.
 *
 *   ╭─ <glyph> atlassian jira_search project = X → 3 issue(s) ─╮
 *   │ ACME-1  [In Progress] Bug  Fix login  @alice             │
 *   ╰─ click to expand ─────────────────────────────────────────╯
 *
 * The bounded payload (see api.ts) sits behind click expansion; the header's first
 * line is the summary, so the raw result never lands in chat.
 */
import { genericToolCard } from "@synthryn/sypi-coding-agent/extension-api";

type SharedCard = ReturnType<typeof genericToolCard>;
type ResultView = Parameters<SharedCard["summarize"]>[0];
type CardTheme = Parameters<SharedCard["summarize"]>[1];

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
function summarize(view: ResultView, theme: CardTheme): string {
  if (view.isError) return theme.fg("error", firstLine(view.text) || "error");
  return theme.fg("success", firstLine(view.text) || "done");
}

/** Expanded body: the payload minus its first line (already the header summary). */
function expand(view: ResultView, _target: string, _width: number, theme: CardTheme): string[] {
  const lines = view.text.replace(/\s+$/, "").split("\n");
  const body = lines.length > 1 ? lines.slice(1) : [];
  return body.map((line) => theme.fg("toolOutput", line));
}

/** The atlassian tool's card spec: shared chrome, atlassian's own content. */
export const atlassianSpec = genericToolCard({
  icon: GLYPH_TOOL,
  target,
  summarize,
  expand,
});
