/**
 * Line anchoring for the fragment kinds, lifted from sypi-hashline rather than
 * re-derived: an 8-hex sha256 of each line (trailing whitespace ignored)
 * addresses it with no line-number drift, an exact tier is tried before a
 * whitespace-relaxed one, and an ambiguous match hard-fails with a candidate
 * table instead of guessing an occurrence. Eight archived tickets closed bugs
 * in that resolver against real corruption; the behaviour is carried across
 * whole. Two things change: nothing here writes - resolvers return new content
 * and the transaction owns the write - and every remedy names something this
 * tool can actually do, since the listing op it used to point at is gone.
 */
import { createHash } from "node:crypto";

export function lineHash(line: string): string {
  return createHash("sha256").update(line.trimEnd()).digest("hex").slice(0, 8);
}

export interface AnchorHit {
  index: number;
  /** Set when the line matched only after leading whitespace was relaxed. */
  relaxed: boolean;
}

export interface AnchorMiss {
  error: string;
}

export type AnchorResult = AnchorHit | AnchorMiss;

export function isMiss(result: AnchorResult): result is AnchorMiss {
  return "error" in result;
}

export interface FileLines {
  lines: string[];
  trailingNewline: boolean;
}

/**
 * An empty file has no lines. Splitting `""` on newlines would yield one
 * phantom blank line, which an `insert` would then write around.
 */
export function splitLines(raw: string): FileLines {
  if (raw === "") return { lines: [], trailingNewline: false };
  const trailingNewline = raw.endsWith("\n");
  return { lines: (trailingNewline ? raw.slice(0, -1) : raw).split("\n"), trailingNewline };
}

export function joinLines(lines: readonly string[], trailingNewline: boolean): string {
  return lines.join("\n") + (trailingNewline && lines.length > 0 ? "\n" : "");
}

function isHexAnchor(anchor: string): boolean {
  return /^[0-9a-f]{8}$/.test(anchor);
}

function trigrams(value: string): Set<string> {
  const grams = new Set<string>();
  const normalized = value.trim();
  for (let i = 0; i + 3 <= normalized.length; i += 1) grams.add(normalized.slice(i, i + 3));
  return grams;
}

const STALE_HASH_REMEDY =
  "the file changed since that hash was taken - re-read the file for fresh anchors";

/** Nearest lines by trigram overlap, so a stale text anchor comes back with a fix. */
function nearestAnchors(lines: readonly string[], anchor: string): string {
  if (isHexAnchor(anchor)) return STALE_HASH_REMEDY;
  const wanted = trigrams(anchor);
  const scored = lines
    .map((line, index) => {
      let score = 0;
      for (const gram of trigrams(line)) if (wanted.has(gram)) score += 1;
      return { index, line, score };
    })
    .filter((entry) => entry.score > 0)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, 5);
  if (scored.length === 0) return "no similar lines found - re-read the file";
  const listing = scored
    .map((entry) => `${lineHash(entry.line)}  L${entry.index + 1}  ${entry.line.trimEnd()}`)
    .join("\n");
  return `nearest candidates:\n${listing}`;
}

/**
 * Candidate table (row number, line, hash, snippet) for an ambiguous match,
 * numbered so an `occurrence` maps 1:1 to a row.
 */
export function candidateTable(lines: readonly string[], matches: readonly number[]): string {
  return matches
    .map((i, n) => {
      const line = lines[i] ?? "";
      return `  ${n + 1}  L${i + 1}  ${lineHash(line)}  ${line.trim()}`;
    })
    .join("\n");
}

/**
 * Resolve an anchor to one line. Exact tier first (hash, or line text with
 * trailing whitespace tolerated); several matches with no `occurrence` is a
 * hard failure with candidates, never a guess.
 */
export function findAnchor(
  lines: readonly string[],
  anchor: string,
  occurrence: number | undefined,
): AnchorResult {
  const target = anchor.trimEnd();
  const matches: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (lineHash(line) === anchor || line.trimEnd() === target) matches.push(i);
  }
  if (matches.length === 0) return relaxedResolve(lines, anchor);
  if (matches.length > 1 && occurrence === undefined) {
    return {
      error:
        `anchor matches ${matches.length} lines - pass occurrence 1-${matches.length} to pick one:\n` +
        candidateTable(lines, matches),
    };
  }
  const pick = matches[(occurrence ?? 1) - 1];
  if (pick === undefined) {
    return {
      error:
        `occurrence ${occurrence ?? 1} is out of range - the anchor matches ${matches.length} line(s), ` +
        `pass occurrence 1-${matches.length}`,
    };
  }
  return { index: pick, relaxed: false };
}

/**
 * No exact match: try a full-trim match, which can only differ in LEADING
 * whitespace since trailing is already tolerated above. A UNIQUE relaxed match
 * resolves and is flagged so the receipt discloses it; SEVERAL never mutate and
 * hard-fail with candidates; none falls through to the nearest-line miss.
 */
function relaxedResolve(lines: readonly string[], anchor: string): AnchorResult {
  if (isHexAnchor(anchor)) {
    return { error: `anchor hash ${anchor} not found - ${STALE_HASH_REMEDY}` };
  }
  const relaxedTarget = anchor.trim();
  const relaxed: number[] = [];
  if (relaxedTarget.length > 0) {
    for (let i = 0; i < lines.length; i += 1) {
      if ((lines[i] ?? "").trim() === relaxedTarget) relaxed.push(i);
    }
  }
  const only = relaxed[0];
  if (relaxed.length === 1 && only !== undefined) return { index: only, relaxed: true };
  if (relaxed.length > 1) {
    return {
      error:
        `no exact match; ${relaxed.length} lines match ignoring whitespace ` +
        `- pass one of these anchor hashes:\n${candidateTable(lines, relaxed)}`,
    };
  }
  return { error: `anchor not found: "${anchor}" - ${nearestAnchors(lines, anchor)}` };
}

/**
 * Resolve an end anchor as the nearest match at or after `fromIndex`, so a
 * common closer (`};`, `);`, `</View>`) binds inside the region instead of
 * failing ambiguous file-wide. Falls back to the same relaxed tier the start
 * anchor uses, so a range never half-resolves.
 */
export function findAnchorFrom(
  lines: readonly string[],
  anchor: string,
  fromIndex: number,
): AnchorResult {
  const target = anchor.trimEnd();
  const from = Math.max(0, fromIndex);
  for (let i = from; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (lineHash(line) === anchor || line.trimEnd() === target) return { index: i, relaxed: false };
  }
  const relaxedTarget = anchor.trim();
  if (!isHexAnchor(anchor) && relaxedTarget.length > 0) {
    for (let i = from; i < lines.length; i += 1) {
      if ((lines[i] ?? "").trim() === relaxedTarget) return { index: i, relaxed: true };
    }
  }
  return {
    error:
      `end anchor not found at or after L${fromIndex + 1}: "${anchor}" - ` +
      nearestAnchors(lines, anchor),
  };
}

export function anchorRow(lines: readonly string[], index: number): string {
  const line = lines[index] ?? "";
  return `${lineHash(line)}  L${index + 1}  ${line.trimEnd()}`;
}

function anchorRows(lines: readonly string[], from: number, to: number): string[] {
  const start = Math.max(0, from);
  const end = Math.min(lines.length - 1, to);
  const rows: string[] = [];
  for (let i = start; i <= end; i += 1) rows.push(anchorRow(lines, i));
  return rows;
}

/** Lines either side of the change that come back carrying fresh anchors. */
const CONTEXT_LINES = 5;
/** Caps so a large edit cannot flood the receipt. */
const CONTEXT_MAX_LINES = 40;
const CONTEXT_MAX_BYTES = 4000;

/**
 * Post-edit context: the changed range plus `CONTEXT_LINES` either side, each
 * row carrying a fresh anchor, so a chained edit needs no intervening read.
 * `changedTo` may sit before `changedFrom` - a delete leaves nothing behind.
 */
export function contextWindow(
  lines: readonly string[],
  changedFrom: number,
  changedTo: number,
): string {
  if (lines.length === 0) return "(file is now empty)";
  const anchorAt = Math.min(Math.max(0, changedFrom), lines.length - 1);
  const rows = anchorRows(
    lines,
    anchorAt - CONTEXT_LINES,
    Math.max(changedFrom, changedTo) + CONTEXT_LINES,
  );
  let kept = rows;
  while (
    kept.length > 1 &&
    (kept.length > CONTEXT_MAX_LINES ||
      Buffer.byteLength(kept.join("\n"), "utf8") > CONTEXT_MAX_BYTES)
  ) {
    kept = kept.slice(0, -1);
  }
  const elided = rows.length - kept.length;
  if (elided === 0) return kept.join("\n");
  return [...kept, `… ${elided} more line(s) - re-read the file for the rest`].join("\n");
}

export function isMarkdown(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

/** Triple-backtick fence opener or closer, indentation tolerated. */
const FENCE = /^\s*```/;

function fenceLines(lines: readonly string[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < lines.length; i += 1) if (FENCE.test(lines[i] ?? "")) out.push(i);
  return out;
}

/**
 * A whitespace-relaxed resolution is a guess, so it must not land mid-construct.
 * The markdown construct that bites is the fenced block: a resolved range
 * covering an ODD number of fence lines cuts one in half, which is how a relaxed
 * edit ends up duplicating a block and eating its closing fence. Returns the
 * unmatched fence line inside the range, or undefined when the range is safe.
 */
export function fenceStraddle(
  lines: readonly string[],
  start: number,
  end: number,
): number | undefined {
  const inside = fenceLines(lines).filter((i) => i >= start && i <= end);
  return inside.length % 2 === 1 ? inside.at(-1) : undefined;
}

/**
 * If the OLD file's fences paired up but the NEW one's do not, name the fence
 * left dangling. A nudge after the edit, never a gate, and silent when the file
 * was already odd.
 */
export function fenceWarning(
  oldLines: readonly string[],
  newLines: readonly string[],
): string | undefined {
  if (fenceLines(oldLines).length % 2 === 1) return undefined;
  const after = fenceLines(newLines);
  if (after.length % 2 === 0) return undefined;
  const index = after.at(-1) ?? 0;
  const text = (newLines[index] ?? "").trim();
  return (
    `code fence unmatched after edit (L${index + 1}: ${text}) ` +
    "- close it or restore the fence this edit removed"
  );
}

interface BracketTally {
  round: { open: number; close: number };
  square: { open: number; close: number };
  curly: { open: number; close: number };
}

/**
 * Count opening against closing brackets. HEURISTIC ONLY: naive character
 * counting that ignores strings, comments and regex literals, so it can
 * false-positive on JSX or generics. Used to nudge after an edit, never to
 * block one.
 */
function bracketTally(text: string): BracketTally {
  const round = { open: 0, close: 0 };
  const square = { open: 0, close: 0 };
  const curly = { open: 0, close: 0 };
  for (const ch of text) {
    if (ch === "(") round.open += 1;
    else if (ch === ")") round.close += 1;
    else if (ch === "[") square.open += 1;
    else if (ch === "]") square.close += 1;
    else if (ch === "{") curly.open += 1;
    else if (ch === "}") curly.close += 1;
  }
  return { round, square, curly };
}

function isBalanced(t: BracketTally): boolean {
  return (
    t.round.open === t.round.close &&
    t.square.open === t.square.close &&
    t.curly.open === t.curly.close
  );
}

/** Signed imbalance for one bracket kind: `+2 close )` or `+1 open (`. */
function delta(
  pair: { open: number; close: number },
  openCh: string,
  closeCh: string,
): string | undefined {
  const diff = pair.close - pair.open;
  if (diff === 0) return undefined;
  return diff > 0 ? `+${diff} close ${closeCh}` : `+${-diff} open ${openCh}`;
}

/**
 * Soft post-edit sanity: if the OLD file's brackets balanced but the NEW one's
 * do not, name the signed per-kind delta. Silent when the old file was already
 * unbalanced - there is no regression to flag.
 */
export function bracketWarning(oldText: string, newText: string): string | undefined {
  const before = bracketTally(oldText);
  if (!isBalanced(before)) return undefined;
  const after = bracketTally(newText);
  if (isBalanced(after)) return undefined;
  const parts = [
    delta(after.round, "(", ")"),
    delta(after.square, "[", "]"),
    delta(after.curly, "{", "}"),
  ].filter((p): p is string => p !== undefined);
  return `brackets unbalanced after edit (${parts.join(", ")}) - verify structure`;
}
