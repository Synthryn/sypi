/**
 * jardopi-toolresult/hygiene: the output-hygiene transforms (emptySentinel,
 * searchCondense, oversizedDump). All pure — the registry owns stashing, so
 * these stay string-in/string-out and unit-testable.
 */
import type { Transform, TransformResult, TransformState } from "./registry.ts";
import { OVERSIZED_CHARS, OVERSIZED_TOKENS } from "./tokenizer.ts";

export const EMPTY_SENTINEL = "(no output)";
export const EMPTY_ERROR_SENTINEL = "(no output — command failed)";

/**
 * Empty-output → explicit sentinel. Scoped to whitespace-only text, so it is the
 * Silent-success filter without ever eating meaningful stdout.
 */
export const emptySentinel: Transform = {
  name: "empty-sentinel",
  match: (state) => state.text.trim() === "",
  run: (state) => ({
    text: state.isError ? EMPTY_ERROR_SENTINEL : EMPTY_SENTINEL,
    lossy: false,
  }),
};

/** Below this token size a grep result is shown verbatim (few matches → useful). */
const SEARCH_MIN_TOKENS = 400;
/** Fraction of non-empty lines that must look like `path:…` to treat as search output. */
const SEARCH_SHAPE_RATIO = 0.7;

/** Leading `path` field of a `path:line:match` / `path:match` search line. */
const SEARCH_LINE = /^([^:\n]+):/;

/**
 * grep/search → filenames + per-file counts (oversized `grep` only). The
 * leading "N matches across M files:" line is a content contract with
 * jardopi-tools' grep card, which re-parses it: change format in lockstep.
 */
export const searchCondense: Transform = {
  name: "search-condense",
  match: (state) => state.toolName === "grep" && state.tokens > SEARCH_MIN_TOKENS,
  run: (state) => {
    const lines = state.text.split("\n").filter((line) => line.length > 0);
    if (lines.length === 0) return undefined;
    const counts = new Map<string, number>();
    let matched = 0;
    for (const line of lines) {
      const hit = SEARCH_LINE.exec(line);
      const file = hit?.[1];
      if (file === undefined) continue;
      matched += 1;
      counts.set(file, (counts.get(file) ?? 0) + 1);
    }
    if (matched / lines.length < SEARCH_SHAPE_RATIO) return undefined;
    const entries = [...counts.entries()].toSorted((a, b) => b[1] - a[1]);
    const total = entries.reduce((sum, [, count]) => sum + count, 0);
    const body = entries
      .map(([file, count]) => `${file} — ${count} ${count === 1 ? "match" : "matches"}`)
      .join("\n");
    const fileWord = entries.length === 1 ? "file" : "files";
    const text = `${total} matches across ${entries.length} ${fileWord}:\n${body}`;
    return { text, lossy: true, note: `${total} grep matches summarized to per-file counts` };
  },
};

const HEAD_LINES = 40;
const TAIL_LINES = 20;
const MAX_ERROR_LINES = 20;
/** Lines matching this are surfaced from the middle so failures aren't elided. */
const ERROR_LINE = /\b(error|errors|failed|failure|exception|panic|fatal|warning)\b/i;

/** Middle-out char truncation for an oversized result with too few lines to slice. */
function middleOut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.ceil(max / 2);
  const tail = max - head;
  const removed = text.length - max;
  return `${text.slice(0, head)}\n… ${removed} chars elided …\n${text.slice(text.length - tail)}`;
}

/**
 * Oversized dump → head + surfaced error/warning lines + tail, with an elision
 * marker naming how to recover them. Too few (very long) lines to slice falls
 * back to char-based middle-out truncation. Always lossy.
 *
 * `read` is exempt: Pi's native read already caps and windows a file (offset +
 * limit), so re-truncating a read here would only hide content the model asked
 * for by range and can re-request the same way.
 */
export const oversizedDump: Transform = {
  name: "oversized-dump",
  match: (state) => state.toolName !== "read" && state.tokens > OVERSIZED_TOKENS,
  run: (state): TransformResult | undefined => {
    const lines = state.text.split("\n");
    if (lines.length > HEAD_LINES + TAIL_LINES + 5) {
      const head = lines.slice(0, HEAD_LINES);
      const tail = lines.slice(lines.length - TAIL_LINES);
      const middle = lines.slice(HEAD_LINES, lines.length - TAIL_LINES);
      const errorLines = middle.filter((line) => ERROR_LINE.test(line)).slice(0, MAX_ERROR_LINES);
      const elided = middle.length - errorLines.length;
      const parts = [head.join("\n")];
      if (errorLines.length > 0) {
        parts.push(`… error/warning lines from the elided region …\n${errorLines.join("\n")}`);
      }
      parts.push(`… ${elided} lines elided …`);
      parts.push(tail.join("\n"));
      return {
        text: parts.join("\n"),
        lossy: true,
        note: `${elided} of ${lines.length} lines elided`,
      };
    }
    const truncated = middleOut(state.text, OVERSIZED_CHARS);
    if (truncated === state.text) return undefined;
    return { text: truncated, lossy: true, note: "oversized output truncated" };
  },
};

/** Re-export so tests can name the state shape without importing the registry. */
export type { TransformState };
