/**
 * jardopi-slop/scan — the pure, injectable slop scanner.
 *
 * No fs, no host, no I/O: the caller reads files and passes text in, so tests
 * drive it with literal strings (the T-095 pure-`gate.ts` model). Only
 * `engine:'regex'` and `engine:'heuristic'` rules run here — `engine:'agent'`
 * rules are model judgment and are returned to the agent as guidance elsewhere.
 *
 * Offset→line is done via a precomputed line-start index + binary search
 * (bisect), built once per file — never by recounting newlines per match (the
 * kill-ai-slop `scan.mjs` model).
 */
import type { Rule } from "./rules.ts";

export interface Hit {
  ruleId: string;
  line: number;
  col: number;
  snippet: string;
}

/** Path segments whose contents are generated and must never be scanned. */
const SKIP_SEGMENTS = new Set(["node_modules", "dist", "build"]);

/**
 * Extensions slop targets: source code + prose docs. Everything else is skipped
 * (T-119) — the tropes are code/prose smells, not data, so images, binaries,
 * lockfiles, and ALL data files (`.json` incl. package.json, `.yaml`, `.toml`)
 * are out of scope regardless of what the enumerator hands us.
 */
const SCANNABLE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".rb",
  ".php",
  ".sh",
  ".css",
  ".scss",
  ".html",
  ".vue",
  ".svelte",
  ".md",
  ".mdx",
]);

/** Lower-cased extension (incl. the dot) of a filename, or "" when it has none. */
function extensionOf(base: string): string {
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot).toLowerCase();
}

/**
 * True for anything slop must NOT scan: build artifacts / generated output
 * (`node_modules/`, `dist/`, `build/`, `*.min.*`), and — the T-119 scope gate —
 * any file whose extension is not in the code+docs allowlist (images, binaries,
 * data/`.json`, extensionless files). Pure string check on the path.
 */
export function shouldSkipPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (/\.min\.[^.]+$/.test(base)) return true;
  if (normalized.split("/").some((segment) => SKIP_SEGMENTS.has(segment))) return true;
  return !SCANNABLE_EXTENSIONS.has(extensionOf(base));
}

/** Offsets at which each line begins (`[0]` is line 1's start). */
export function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) starts.push(i + 1);
  }
  return starts;
}

/**
 * Map a byte offset to its 1-based line/col via binary search over the
 * line-start index — the largest start `<= offset`. CRLF is handled by the
 * `\n` split (the `\r` stays inside the line, before the newline).
 */
export function offsetToLineCol(
  lineStarts: readonly number[],
  offset: number,
): {
  line: number;
  col: number;
} {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const start = lineStarts[mid];
    if (start !== undefined && start <= offset) lo = mid;
    else hi = mid - 1;
  }
  const lineStart = lineStarts[lo] ?? 0;
  return { line: lo + 1, col: offset - lineStart + 1 };
}

const SNIPPET_MAX = 100;

/** A one-line, length-capped view of a matched span for reporting. */
function snippetOf(match: string): string {
  const firstLine = match.split("\n", 1)[0] ?? match;
  const trimmed = firstLine.trim();
  return trimmed.length > SNIPPET_MAX ? `${trimmed.slice(0, SNIPPET_MAX - 1)}…` : trimmed;
}

/**
 * Compile a rule's stored (byte-faithful) regex into an executable one. The
 * stored pattern may use an inline `(?m)` prefix (V8 rejects inline flag
 * groups) — it is stripped and re-expressed as the `m` flag. Base flags are
 * `giu`: global (matchAll), case-insensitive (the corpus authoring convention),
 * unicode (required by `\p{Extended_Pictographic}` and correct for astral emoji
 * in char classes). Returns undefined for an absent or uncompilable pattern.
 */
export function compileRuleRegex(regex: string | undefined): RegExp | undefined {
  if (regex === undefined || regex === "") return undefined;
  let source = regex;
  let flags = "giu";
  if (source.includes("(?m)")) {
    source = source.split("(?m)").join("");
    flags += "m";
  }
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
}

/**
 * Density gates for `heuristic` rules keyed by id: the rule's regex finds
 * candidates and the gate decides whether the density warrants flagging (so a
 * single legitimate em-dash doesn't trip the overuse rule). A heuristic rule
 * with no gate keeps every match — its regex already encodes the density (e.g.
 * `(**...**){3,}`, `·..·..·`).
 */
const HEURISTIC_GATES: Record<string, (text: string, matchCount: number) => boolean> = {
  // is-this-ai-slop: >=3 occurrences AND >=0.4 per 1000 chars.
  "em-dash-overuse": (text, matchCount) =>
    matchCount >= 3 && matchCount / Math.max(text.length / 1000, 1) >= 0.4,
};

/**
 * Scan `text` against `rules`, returning every regex/heuristic hit. Pure:
 * disabled rules (`enabled:false`) and `agent` rules are skipped; the caller is
 * responsible for path skipping (`shouldSkipPath`) and frontend scope gating.
 */
export function scan(text: string, rules: readonly Rule[]): Hit[] {
  const lineStarts = buildLineStarts(text);
  const hits: Hit[] = [];
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    if (rule.engine === "agent") continue;
    const regex = compileRuleRegex(rule.regex);
    if (regex === undefined) continue;
    const matches = [...text.matchAll(regex)];
    if (matches.length === 0) continue;
    if (rule.engine === "heuristic") {
      const gate = HEURISTIC_GATES[rule.id];
      if (gate !== undefined && !gate(text, matches.length)) continue;
    }
    for (const match of matches) {
      const offset = match.index ?? 0;
      const { line, col } = offsetToLineCol(lineStarts, offset);
      hits.push({ ruleId: rule.id, line, col, snippet: snippetOf(match[0]) });
    }
  }
  return hits;
}

/**
 * Path-aware convenience wrapper: returns no hits for a build-artifact path,
 * otherwise scans the text. Still pure — the caller supplies the file text.
 */
export function scanFile(path: string, text: string, rules: readonly Rule[]): Hit[] {
  if (shouldSkipPath(path)) return [];
  return scan(text, rules);
}
