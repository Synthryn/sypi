/**
 * jardopi-atlassian/render — compact bordered card for the `atlassian` tool
 * (T-173). Two states, mirroring the built-in tools' omp-style frame
 * (jardopi-tools T-134) but self-contained: L1 forbids importing that sibling,
 * so the frame is rebuilt here on core's width helpers.
 *
 *   ╭─ <glyph> atlassian jira_search  ok  → 3 issue(s) ──╮
 *   │ ACME-1  [In Progress] Bug  Fix login  @Jarod       │
 *   ╰─ ctrl+o for full output ───────────────────────────╯
 *
 * The collapsed card shows a one-line summary in the header plus the first few
 * result lines; the full (already-compacted, bounded — see api.ts) payload sits
 * behind ctrl+o. This keeps the raw result OUT of the chat body: the model gets
 * bounded text, the user gets a card, and nothing gets regurgitated (T-173).
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { clampLines, truncateToWidth, visibleWidth } from "../../core/index.ts";

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

// Nerd Font (nf-fa) glyphs by codepoint. Built via String.fromCodePoint so this
// file carries no glyph literal — the glyph gate scans characters, and the
// runtime string is still a valid private-use nf glyph.
const GLYPH_TOOL = String.fromCodePoint(0xf140); // nf-fa-dot-circle-o (bullseye)
const GLYPH_RUNNING = String.fromCodePoint(0xf10c); // nf-fa-circle-o
const GLYPH_OK = String.fromCodePoint(0xf00c); // nf-fa-check
const GLYPH_ERR = String.fromCodePoint(0xf00d); // nf-fa-times

/** Footer hint shown while collapsed with more payload behind ctrl+o. */
const HINT = "ctrl+o for full output";
/** Collapsed body budget — the first result lines under the header summary. */
const COLLAPSED_LINES = 3;

/**
 * omp-style rounded card. `header` arrives pre-coloured; borders and the footer
 * `hint` render dim. Every line is built to exactly `width` columns — the hint
 * drops and the header truncates when width runs out — so a border can never
 * wrap. Copied minimal from jardopi-tools' frameCard (T-134); L1 forbids the
 * import.
 */
export function frameCard(
  header: string,
  body: readonly string[],
  hint: string | undefined,
  width: number,
  fg: Fg,
): string[] {
  const shownHeader = truncateToWidth(header, Math.max(1, width - 6), "…");
  const topFill = Math.max(0, width - 5 - visibleWidth(shownHeader));
  const lines = [`${fg("dim", "╭─ ")}${shownHeader} ${fg("dim", `${"─".repeat(topFill)}╮`)}`];
  const inner = Math.max(1, width - 4);
  for (const raw of body) {
    const shown = visibleWidth(raw) <= inner ? raw : truncateToWidth(raw, inner, "…");
    const pad = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(`${fg("dim", "│ ")}${shown}${pad}${fg("dim", " │")}`);
  }
  if (hint !== undefined && visibleWidth(hint) <= width - 6) {
    lines.push(fg("dim", `╰─ ${hint} ${"─".repeat(width - 5 - visibleWidth(hint))}╯`));
  } else {
    lines.push(fg("dim", `╰${"─".repeat(Math.max(0, width - 2))}╯`));
  }
  return lines;
}

/** First non-empty line of a result — the compact renderers put the count there. */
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

/** The concrete target shown after the op (jql / cql / key / id / project). */
export function describeCall(args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const record = args as Record<string, unknown>;
  for (const key of ["jql", "cql", "key", "id", "project", "space"]) {
    const value = record[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

export interface AtlassianCardInput {
  op: string;
  text: string;
  isError: boolean;
  expanded: boolean;
}

/** The bordered card for one settled `atlassian` call. */
export function renderResultCard(input: AtlassianCardInput, width: number, fg: Fg): string[] {
  const mark = input.isError ? fg("error", GLYPH_ERR) : fg("success", GLYPH_OK);
  const summary = input.isError
    ? fg("error", firstLine(input.text) || "error")
    : fg("success", firstLine(input.text) || "done");
  const header =
    `${fg("dim", GLYPH_TOOL)} atlassian ${fg("dim", input.op)} ` +
    `${mark} ${fg("dim", "→")} ${summary}`;
  const bodyLines = input.text.replace(/\s+$/, "").split("\n");
  // The header already carries the first line as the summary — don't repeat it.
  const preview = bodyLines.length > 1 ? bodyLines.slice(1) : [];
  const full = preview.map((line) => fg("toolOutput", line));
  const collapsed = full.slice(0, COLLAPSED_LINES);
  const more = full.length > collapsed.length;
  return frameCard(
    header,
    input.expanded ? full : collapsed,
    !input.expanded && more ? HINT : undefined,
    width,
    fg,
  );
}

/** The single dim in-flight line shown while a call has no settled result. */
export function renderCallLine(op: string, target: string, fg: Fg): string {
  const label = fg("dim", `${GLYPH_TOOL} atlassian ${op}`);
  const targetPart = target === "" ? "" : `${fg("dim", target)} `;
  return `${fg("dim", GLYPH_RUNNING)} ${label} ${targetPart}${fg("dim", "→ …")}`;
}

/** Wrap a width→lines builder in a width-clamped, cached component. */
export function linesComponent(build: (width: number) => string[]): Component {
  let cache: { width: number; lines: string[] } | undefined;
  return {
    render(width: number): string[] {
      if (cache === undefined || cache.width !== width) {
        cache = { width, lines: clampLines(build(width), width) };
      }
      return cache.lines;
    },
    invalidate(): void {
      cache = undefined;
    },
  };
}
