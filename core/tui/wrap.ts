/**
 * jardopi-core/tui/wrap — column-aware, span-aware word wrap (primitives tier).
 *
 * Promoted out of `keyvalue.ts` (T-345) so every surface that wraps styled text
 * — key/value values, progress details, preview panes — shares one wrapper
 * instead of re-deriving word-break + repaint logic. Each run is split on
 * whitespace and its fragments repainted with the run's role, so a colour is
 * never carried across a wrap nor cut mid-escape; a word longer than the width is
 * hard-split; whitespace never opens a line.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Fg } from "../card.ts";
import { visibleWidth } from "../width.ts";
import type { StyledText } from "./span.ts";

/** One flattened run: contiguous text under one effective role (undefined = unpainted). */
interface Run {
  readonly role: ThemeColor | undefined;
  readonly text: string;
}

/** Flatten a styled tree into role-tagged runs (a local, wrap-only view of the tree). */
function toRuns(node: StyledText, role: ThemeColor | undefined, out: Run[]): void {
  if (typeof node === "string") {
    if (node !== "") out.push({ role, text: node });
    return;
  }
  if ("content" in node) {
    for (const child of node.content) toRuns(child, node.role ?? role, out);
    return;
  }
  for (const child of node) toRuns(child, role, out);
}

/** Paint one run fragment with its role (unpainted when the run had none). */
function paint(role: ThemeColor | undefined, text: string, fg: Fg): string {
  return role === undefined ? text : fg(role, text);
}

/**
 * Word-wrap styled text to `width` columns, returning painted lines. Each run is
 * split on whitespace and its fragments repainted with the run's role; a word
 * longer than the width is hard-split. Whitespace never opens a line.
 */
export function wrapStyled(text: StyledText, width: number, fg: Fg): string[] {
  const w = Math.max(1, width);
  const runs: Run[] = [];
  toRuns(text, undefined, runs);
  const lines: string[] = [];
  let line = "";
  let len = 0;
  for (const run of runs) {
    for (const token of run.text.split(/(\s+)/)) {
      if (token === "") continue;
      if (token.trim() === "") {
        if (len > 0 && len < w) {
          line += " ";
          len += 1;
        }
        continue;
      }
      let word = token;
      while (word.length > 0) {
        if (len > 0 && len + visibleWidth(word) > w) {
          lines.push(line);
          line = "";
          len = 0;
        }
        const room = w - len;
        const fits = visibleWidth(word) <= room;
        const piece = fits ? word : word.slice(0, Math.max(1, room));
        line += paint(run.role, piece, fg);
        len += visibleWidth(piece);
        word = word.slice(piece.length);
        if (word.length > 0) {
          lines.push(line);
          line = "";
          len = 0;
        }
      }
    }
  }
  if (line !== "" || lines.length === 0) lines.push(line);
  // Trailing whitespace is literal (never inside an escape), so trimming a
  // dangling space left before a wrap is safe and matches wrapSpans.
  return lines.map((l) => l.trimEnd());
}
