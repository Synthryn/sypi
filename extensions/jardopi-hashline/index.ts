/**
 * jardopi-hashline — the ONE edit tool. Content-hash-anchored edits: every line
 * has a stable 8-hex anchor (sha256 of the line, trailing whitespace ignored),
 * so edits address by anchor hash or exact line text with no line-number drift.
 * On a miss the tool returns nearest candidate anchors; every edit returns fresh
 * anchors for the touched region so follow-up edits need no re-read.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/index.ts";

export function lineHash(line: string): string {
  return createHash("sha256").update(line.trimEnd()).digest("hex").slice(0, 8);
}

interface AnchorMatch {
  index: number;
  /** set when the line was matched only after relaxing leading/trailing whitespace */
  relaxed?: boolean;
}

interface AnchorMiss {
  error: string;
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

function nearestAnchors(lines: readonly string[], anchor: string): string {
  if (isHexAnchor(anchor)) {
    return "anchor hash not found — file changed since it was computed. Run op:anchors to refresh.";
  }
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
  if (scored.length === 0) return "no similar lines found. Run op:anchors to list the file.";
  const listing = scored
    .map((entry) => `${lineHash(entry.line)}  L${entry.index + 1}  ${entry.line.trimEnd()}`)
    .join("\n");
  return `nearest candidates:\n${listing}`;
}

/**
 * Render a short candidate table (line, hash, trimmed snippet) for an ambiguous
 * or whitespace-relaxed match, numbered so an `occurrence` maps 1:1 to a row.
 */
function candidateTable(lines: readonly string[], matches: readonly number[]): string {
  return matches
    .map((i, n) => {
      const line = lines[i] ?? "";
      return `  ${n + 1}  L${i + 1}  ${lineHash(line)}  ${line.trim()}`;
    })
    .join("\n");
}

function findAnchor(
  lines: readonly string[],
  anchor: string,
  occurrence: number | undefined,
): AnchorMatch | AnchorMiss {
  const target = anchor.trimEnd();
  const matches: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (lineHash(line) === anchor || line.trimEnd() === target) matches.push(i);
  }
  if (matches.length === 0) {
    // No exact (trailing-whitespace-tolerant) match. Relax to full-trim so an
    // anchor differing only in leading whitespace still resolves — but ONLY when
    // it is unique. Ambiguous relaxation never mutates; it hard-fails with
    // candidates. Relaxation picks the line to edit; the caller's replacement
    // text is written verbatim, so no indentation is ever rewritten.
    return relaxedResolve(lines, anchor);
  }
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
      error: `occurrence ${occurrence ?? 1} out of range - anchor matches ${matches.length} line(s)`,
    };
  }
  return { index: pick };
}

/**
 * No exact match: try a whitespace-relaxed (full-trim) match. A relaxed match
 * only ever differs in LEADING whitespace (trailing is already tolerated by the
 * exact tier). A UNIQUE relaxed match resolves and is flagged so the receipt can
 * disclose it; MULTIPLE never mutate and hard-fail with candidates; none falls
 * through to the nearest-candidate miss.
 */
function relaxedResolve(lines: readonly string[], anchor: string): AnchorMatch | AnchorMiss {
  if (isHexAnchor(anchor)) {
    return { error: `anchor not found: "${anchor}". ${nearestAnchors(lines, anchor)}` };
  }
  const relaxedTarget = anchor.trim();
  const relaxed: number[] = [];
  if (relaxedTarget.length > 0) {
    for (let i = 0; i < lines.length; i += 1) {
      if ((lines[i] ?? "").trim() === relaxedTarget) relaxed.push(i);
    }
  }
  if (relaxed.length === 1) {
    return { index: relaxed[0] ?? 0, relaxed: true };
  }
  if (relaxed.length > 1) {
    return {
      error:
        `no exact match; ${relaxed.length} lines match ignoring whitespace ` +
        `- pick one and use its hash:\n${candidateTable(lines, relaxed)}`,
    };
  }
  return { error: `anchor not found: "${anchor}". ${nearestAnchors(lines, anchor)}` };
}

/**
 * Resolve an anchor as the nearest match at or after `fromIndex`. Used for a
 * region's endAnchor so a common closer (`};`, `);`, `</View>`) binds to the
 * first such line inside the region instead of matching ambiguously file-wide.
 * Falls back to the same whitespace-relaxed tier the start anchor uses, so a
 * range whose start relaxed does not half-resolve — both ends come from the
 * same tier or the range fails closed.
 */
function findAnchorFrom(
  lines: readonly string[],
  anchor: string,
  fromIndex: number,
): AnchorMatch | AnchorMiss {
  const target = anchor.trimEnd();
  const from = Math.max(0, fromIndex);
  for (let i = from; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (lineHash(line) === anchor || line.trimEnd() === target) return { index: i };
  }
  const relaxedTarget = anchor.trim();
  if (!isHexAnchor(anchor) && relaxedTarget.length > 0) {
    for (let i = from; i < lines.length; i += 1) {
      if ((lines[i] ?? "").trim() === relaxedTarget) return { index: i, relaxed: true };
    }
  }
  return {
    error:
      `end anchor not found at or after L${fromIndex + 1}: "${anchor}". ` +
      nearestAnchors(lines, anchor),
  };
}

function anchorRow(lines: readonly string[], index: number): string {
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

function anchorListing(lines: readonly string[], from: number, to: number): string {
  return anchorRows(lines, from, to).join("\n");
}

/** Lines either side of the changed range that come back with fresh anchors. */
const CONTEXT_LINES = 5;
/** Hard caps on the post-edit context so a large edit cannot flood the receipt. */
const CONTEXT_MAX_LINES = 40;
const CONTEXT_MAX_BYTES = 4000;

/**
 * Post-edit context: the changed range plus `CONTEXT_LINES` either side, each
 * row carrying a fresh anchor, so a chained edit needs no intervening read.
 * `changedTo` may sit before `changedFrom` (a delete leaves nothing behind).
 * Bounded by line and byte caps; anything dropped is named, never silent.
 */
function contextWindow(lines: readonly string[], changedFrom: number, changedTo: number): string {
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
  return [...kept, `… ${elided} more line(s) - run op:anchors for the full listing`].join("\n");
}

function isMarkdown(path: string): boolean {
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
 * The markdown construct that bites is the fenced code block: a resolved range
 * covering an ODD number of fence lines cuts a block in half, which is how a
 * relaxed edit ends up duplicating a block and eating the closing fence.
 * Returns the unmatched fence line inside the range, or undefined when safe.
 */
function fenceStraddle(lines: readonly string[], start: number, end: number): number | undefined {
  const inside = fenceLines(lines).filter((i) => i >= start && i <= end);
  return inside.length % 2 === 1 ? inside.at(-1) : undefined;
}

/**
 * Markdown analogue of `bracketWarning`: if the OLD file's fences paired up but
 * the NEW one's do not, name the fence left dangling. Same discipline — a nudge
 * after the write, never a gate, and silent when the file was already odd.
 */
function fenceWarning(
  oldLines: readonly string[],
  newLines: readonly string[],
): string | undefined {
  if (fenceLines(oldLines).length % 2 === 1) return undefined;
  const after = fenceLines(newLines);
  if (after.length % 2 === 0) return undefined;
  const index = after.at(-1) ?? 0;
  const text = (newLines[index] ?? "").trim();
  return (
    `warning: code fence unmatched after edit (L${index + 1}: ${text}) ` +
    `- close it or restore the fence this edit removed`
  );
}

interface BracketTally {
  round: { open: number; close: number };
  square: { open: number; close: number };
  curly: { open: number; close: number };
}

/**
 * Count opening vs closing brackets across whole text. HEURISTIC ONLY: naive
 * character counting that ignores strings, comments, and regex literals, so it
 * can false-positive on JSX, TS generics, or `<`/`>` operators. Used only to
 * nudge after an edit, never to block it.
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

/** Signed imbalance for one bracket kind: `+2 close )` or `+1 open (`, else undefined. */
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
 * Soft post-edit sanity: if the OLD file's brackets were balanced but the NEW
 * one's are not, return a labeled heuristic warning. Returns undefined when the
 * old file was already unbalanced (no regression to flag) or the new file stays
 * balanced. Naive by design (see `bracketTally`); a nudge, never a gate.
 */
function bracketWarning(oldText: string, newText: string): string | undefined {
  const before = bracketTally(oldText);
  if (!isBalanced(before)) return undefined;
  const after = bracketTally(newText);
  if (isBalanced(after)) return undefined;
  const parts = [
    delta(after.round, "(", ")"),
    delta(after.square, "[", "]"),
    delta(after.curly, "{", "}"),
  ].filter((p): p is string => p !== undefined);
  return `warning: brackets unbalanced after edit (${parts.join(", ")}) - verify structure`;
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("anchors"),
      Type.Literal("replace"),
      Type.Literal("insert"),
      Type.Literal("delete"),
    ],
    { description: "anchors: list line anchors · replace/insert/delete: apply an edit" },
  ),
  path: Type.String({ description: "File path (absolute or relative to cwd)" }),
  anchor: Type.Optional(
    Type.String({
      description:
        "Target line: its 8-hex anchor hash or the exact line text. " +
        'insert also accepts "@start" / "@end".',
    }),
  ),
  endAnchor: Type.Optional(
    Type.String({ description: "End of a multi-line region (replace/delete), inclusive" }),
  ),
  text: Type.Optional(Type.String({ description: "New content (replace/insert)" })),
  occurrence: Type.Optional(
    Type.Number({ description: "1-based pick when the anchor matches several lines" }),
  ),
});

interface EditDetails {
  op: string;
  path: string;
  startLine: number;
  endLine: number;
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/**
 * The compact card for the hashline edit tool. Unlike Pi's built-in edit,
 * hashline returns no `details.diff` (its body is the op summary + fresh anchors
 * + an optional bracket warning), so a diff card is impossible without touching
 * execute. Falls back to the generic full-text expand, but keeps the header
 * edit-like: the file path as the target and the op's first line ("replaced
 * L4-L6 with 2 line(s)") as the summary rather than a bare line count.
 */
const editCard = genericToolCard({
  target: (args) => strArg(args, "path") ?? "",
  summarize: (view, fg) => {
    if (view.isError) return fg("error", view.text.split("\n")[0]?.trim() || "error");
    const first = view.text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim();
    return fg("success", first ?? "done");
  },
});

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "edit",
    label: "Hashline Edit",
    description:
      "Edit files via content-hash line anchors. op:anchors lists `hash L# text` for a file; " +
      "op:replace/insert/delete apply edits addressed by anchor hash or exact line text. " +
      "Edits return fresh anchors for the touched region — no re-read needed.",
    parameters,
    ...toolCardRenderers("edit", editCard),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const path = isAbsolute(params.path) ? params.path : join(ctx.cwd, params.path);
      let raw: string;
      try {
        raw = readFileSync(path, "utf8");
      } catch {
        return fail(`cannot read ${path}`);
      }
      const hadTrailingNewline = raw.endsWith("\n");
      const lines = hadTrailingNewline ? raw.slice(0, -1).split("\n") : raw.split("\n");

      if (params.op === "anchors") {
        return {
          content: [{ type: "text", text: anchorListing(lines, 0, lines.length - 1) }],
          details: { op: "anchors", path, startLine: 1, endLine: lines.length } as EditDetails,
        };
      }

      if (params.anchor === undefined) return fail(`op:${params.op} requires an anchor`);
      if ((params.op === "replace" || params.op === "insert") && params.text === undefined) {
        return fail(`op:${params.op} requires text`);
      }
      // Anchors address a single line by hash or exact text. A newline in an
      // anchor means the caller wants a range — tell them the right shape.
      if (params.anchor.includes("\n") || (params.endAnchor?.includes("\n") ?? false)) {
        return fail(
          "anchors are single-line - for a multi-line range set anchor to the first line and endAnchor to the last",
        );
      }

      let start: number;
      let startRelaxed = false;
      if (params.op === "insert" && params.anchor === "@start") {
        start = -1;
      } else if (params.op === "insert" && params.anchor === "@end") {
        start = lines.length - 1;
      } else {
        const found = findAnchor(lines, params.anchor, params.occurrence);
        if ("error" in found) return fail(found.error);
        start = found.index;
        startRelaxed = found.relaxed === true;
      }

      let end = start;
      let endRelaxed = false;
      if (params.endAnchor !== undefined && (params.op === "replace" || params.op === "delete")) {
        // Resolve the end anchor as the nearest match at or after start, so a
        // common closer disambiguates by position rather than failing ambiguous.
        const found = findAnchorFrom(lines, params.endAnchor, start);
        if ("error" in found) return fail(found.error);
        end = found.index;
        endRelaxed = found.relaxed === true;
        // Dead-safe guard: findAnchorFrom never returns end < start, kept anyway.
        if (end < start) return fail(`endAnchor (L${end + 1}) is before anchor (L${start + 1})`);
      }

      // A relaxed resolution that would cut a fenced block in half never
      // mutates: it is the shape that duplicates a block and takes the closing
      // fence with it. An exact anchor hash still targets the same lines.
      if (
        (startRelaxed || endRelaxed) &&
        isMarkdown(path) &&
        (params.op === "replace" || params.op === "delete")
      ) {
        const fence = fenceStraddle(lines, start, end);
        if (fence !== undefined) {
          const rows = [...new Set([start, fence, end])]
            .toSorted((a, b) => a - b)
            .map((i) => anchorRow(lines, i))
            .join("\n");
          return fail(
            `relaxed match L${start + 1}-L${end + 1} would split the code fence at L${fence + 1} ` +
              `- pass an anchor hash to target these lines exactly:\n${rows}`,
          );
        }
      }

      const next = [...lines];
      const newLines = params.text !== undefined ? params.text.split("\n") : [];
      // Name both resolved anchors so the receipt is unambiguous about the exact
      // range that changed — a single-line edit shows one, a range shows both.
      const startHash = lineHash(lines[start] ?? "");
      const endHash = lineHash(lines[end] ?? "");
      const rangeDesc =
        end > start
          ? `L${start + 1}-L${end + 1} (anchor ${startHash} .. endAnchor ${endHash})`
          : `L${start + 1} (anchor ${startHash})`;
      let summary: string;
      if (params.op === "replace") {
        next.splice(start, end - start + 1, ...newLines);
        summary = `replaced ${rangeDesc} with ${newLines.length} line(s)`;
      } else if (params.op === "insert") {
        next.splice(start + 1, 0, ...newLines);
        summary = `inserted ${newLines.length} line(s) after L${start + 1}`;
      } else {
        next.splice(start, end - start + 1);
        summary = `deleted ${rangeDesc}`;
      }

      const nextText = next.join("\n");
      writeFileSync(path, nextText + (hadTrailingNewline ? "\n" : ""));

      // The range that now exists in the new file: what a follow-up edit needs
      // fresh anchors around. A delete leaves nothing, so its `to` sits before
      // its `from` and only the surrounding context comes back.
      const changedFrom = params.op === "insert" ? start + 1 : start;
      const changedTo =
        params.op === "delete" ? start - 1 : changedFrom + Math.max(0, newLines.length - 1);
      const freshAnchors = contextWindow(next, changedFrom, changedTo);
      const warnings = [
        bracketWarning(raw, nextText),
        isMarkdown(path) ? fenceWarning(lines, next) : undefined,
      ].filter((line): line is string => line !== undefined);
      // Disclose a whitespace-relaxed resolution so an auto-picked line is
      // auditable in the receipt, per the never-destroy-code contract.
      const relaxedRange = end > start ? `L${start + 1}-L${end + 1}` : `L${start + 1}`;
      const disclosure =
        startRelaxed || endRelaxed ? `matched ${relaxedRange} (whitespace relaxed)` : undefined;
      const body = [summary, disclosure, freshAnchors, ...warnings]
        .filter((line): line is string => line !== undefined)
        .join("\n");
      return {
        content: [{ type: "text", text: body }],
        details: {
          op: params.op,
          path,
          startLine: start + 1,
          endLine: end + 1,
        } as EditDetails,
      };
    },
  });
}
