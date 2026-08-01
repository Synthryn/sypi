/**
 * Per-kind resolvers for the seven text kinds. Each takes the file as it was
 * snapshotted and returns the content it should have - never a write, so a
 * batch can resolve every anchor in every file before the transaction opens.
 * Routing runs here too, against what is on disk rather than the model's guess,
 * so an absent file becomes a `create` with the reroute disclosed and every
 * refusal names the kind that would have worked.
 */
import {
  anchorRow,
  bracketWarning,
  contextWindow,
  fenceStraddle,
  fenceWarning,
  findAnchor,
  findAnchorFrom,
  isMarkdown,
  isMiss,
  joinLines,
  lineHash,
  splitLines,
} from "./anchors.ts";
import { route } from "./routing.ts";
import type { Edit } from "./schema.ts";
import { contentSha } from "./transaction.ts";

/** Every kind except `ast`, which resolves against a parser and is async. */
export type TextEdit = Exclude<Edit, { kind: "ast" }>;

/** The file as phase 2 snapshotted it. `path` is quoted back in every message. */
export interface FileEditContext {
  path: string;
  text: string;
  existed: boolean;
}

/** One file's resolved outcome. `next: undefined` removes the file. */
export interface ResolvedChange {
  path: string;
  next: string | undefined;
  /** One past-tense line for the receipt. */
  summary: string;
  /** Disclosures: a reroute, a relaxed match, the fresh anchors around the edit. */
  notes: string[];
  /** Post-edit heuristics. A nudge in the receipt, never a refusal. */
  warnings: string[];
}

export type Resolution = { ok: true; changes: ResolvedChange[] } | { ok: false; message: string };

export function refuse(message: string): Resolution {
  return { ok: false, message };
}

/**
 * A written file ends in a newline, as core apply_patch add-file behavior does. The one
 * byte is added, never removed: content that already ends in a newline, or is
 * empty, is written exactly as supplied.
 */
function withTrailingNewline(content: string): string {
  return content === "" || content.endsWith("\n") ? content : `${content}\n`;
}

function shaMismatch(file: FileEditContext, expectSha: string | undefined): string | undefined {
  if (expectSha === undefined) return undefined;
  const actual = contentSha(file.text);
  if (actual === expectSha.trim().toLowerCase()) return undefined;
  return (
    `edit ${file.path}: the file no longer matches sha ${expectSha.trim().slice(0, 12)} ` +
    `(it is now ${actual.slice(0, 12)}) - re-read it and retry`
  );
}

/**
 * A whole-file rewrite that resends a large file to change a handful of lines
 * is an anchor edit spelled expensively, and it risks dropping everything the
 * model did not bother to repeat. Both bounds are deliberate: the file has to
 * be big enough for the resend to cost something, and the change small enough
 * that naming the lines is plainly easier than restating the file.
 */
const REWRITE_GUARD_MIN_FILE_LINES = 40;
const REWRITE_GUARD_MAX_CHANGED_LINES = 5;

/**
 * How many lines differ, counted as a multiset so an inserted line does not
 * report every line below it as changed.
 */
function differingLines(oldLines: readonly string[], newLines: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const line of oldLines) counts.set(line, (counts.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of newLines) {
    const left = counts.get(line) ?? 0;
    if (left > 0) counts.set(line, left - 1);
    else added += 1;
  }
  let removed = 0;
  for (const left of counts.values()) removed += left;
  return Math.max(added, removed);
}

function createFile(path: string, content: string, notes: string[]): Resolution {
  const next = withTrailingNewline(content);
  const lines = splitLines(next).lines;
  return {
    ok: true,
    changes: [
      {
        path,
        next,
        summary: `created ${path} with ${lines.length} line(s)`,
        notes,
        warnings: [],
      },
    ],
  };
}

function rewriteFile(
  edit: Extract<TextEdit, { kind: "rewrite" }>,
  file: FileEditContext,
  notes: string[],
): Resolution {
  const stale = shaMismatch(file, edit.expectSha);
  if (stale !== undefined) return refuse(stale);

  const next = withTrailingNewline(edit.content);
  const before = splitLines(file.text).lines;
  const after = splitLines(next).lines;
  const differing = differingLines(before, after);
  if (differing === 0) {
    return refuse(`edit ${file.path}: the file already has this content - drop the edit`);
  }
  if (
    before.length >= REWRITE_GUARD_MIN_FILE_LINES &&
    differing <= REWRITE_GUARD_MAX_CHANGED_LINES
  ) {
    return refuse(
      `edit ${file.path}: kind:rewrite resends ${before.length} lines to change ${differing} of them ` +
        "- use kind:anchor for one line, or kind:range for a span",
    );
  }
  const warnings = [
    bracketWarning(file.text, next),
    isMarkdown(file.path) ? fenceWarning(before, after) : undefined,
  ].filter((line): line is string => line !== undefined);
  return {
    ok: true,
    changes: [
      {
        path: file.path,
        next,
        summary: `rewrote ${file.path}: ${before.length} line(s) to ${after.length}`,
        notes,
        warnings,
      },
    ],
  };
}

function deleteWholeFile(
  edit: Extract<TextEdit, { kind: "deleteFile" }>,
  file: FileEditContext,
  notes: string[],
): Resolution {
  const stale = shaMismatch(file, edit.expectSha);
  if (stale !== undefined) return refuse(stale);
  return {
    ok: true,
    changes: [
      { path: file.path, next: undefined, summary: `removed ${file.path}`, notes, warnings: [] },
    ],
  };
}

interface Span {
  start: number;
  end: number;
  relaxed: boolean;
}

/**
 * Resolve one anchor, or a start/end pair, to a line span. An anchor addresses
 * a single line, so a newline inside one means the caller wanted a range and is
 * told the shape that gives them one.
 */
function resolveSpan(
  file: FileEditContext,
  lines: readonly string[],
  anchor: string,
  endAnchor: string | undefined,
  occurrence: number | undefined,
): Span | { error: string } {
  if (anchor.includes("\n") || (endAnchor?.includes("\n") ?? false)) {
    return {
      error:
        `edit ${file.path}: anchors address one line - set anchor to the first line ` +
        "and endAnchor to the last for a span",
    };
  }
  const start = findAnchor(lines, anchor, occurrence);
  if (isMiss(start)) return { error: `edit ${file.path}: ${start.error}` };
  if (endAnchor === undefined)
    return { start: start.index, end: start.index, relaxed: start.relaxed };

  const end = findAnchorFrom(lines, endAnchor, start.index);
  if (isMiss(end)) return { error: `edit ${file.path}: ${end.error}` };
  return { start: start.index, end: end.index, relaxed: start.relaxed || end.relaxed };
}

/**
 * A relaxed resolution is a guess, so it must not land mid-construct. In
 * markdown the construct that bites is the fenced block: a span covering an odd
 * number of fence lines duplicates the block and eats its closing fence.
 */
function fenceRefusal(
  file: FileEditContext,
  lines: readonly string[],
  span: Span,
): string | undefined {
  if (!span.relaxed || !isMarkdown(file.path)) return undefined;
  const fence = fenceStraddle(lines, span.start, span.end);
  if (fence === undefined) return undefined;
  const rows = [...new Set([span.start, fence, span.end])]
    .toSorted((a, b) => a - b)
    .map((i) => anchorRow(lines, i))
    .join("\n");
  return (
    `edit ${file.path}: the relaxed match L${span.start + 1}-L${span.end + 1} would split the ` +
    `code fence at L${fence + 1} - pass an anchor hash to target these lines exactly:\n${rows}`
  );
}

function spanDescription(lines: readonly string[], span: Span): string {
  const startHash = lineHash(lines[span.start] ?? "");
  if (span.end === span.start) return `L${span.start + 1} (anchor ${startHash})`;
  const endHash = lineHash(lines[span.end] ?? "");
  return `L${span.start + 1}-L${span.end + 1} (anchor ${startHash} .. endAnchor ${endHash})`;
}

interface SpliceResult {
  next: string[];
  changedFrom: number;
  changedTo: number;
}

/** The range that exists in the NEW file - what a follow-up edit anchors on. */
function splice(
  lines: readonly string[],
  span: Span,
  replacement: readonly string[] | undefined,
): SpliceResult {
  const next = [...lines];
  if (replacement === undefined) {
    next.splice(span.start, span.end - span.start + 1);
    return { next, changedFrom: span.start, changedTo: span.start - 1 };
  }
  next.splice(span.start, span.end - span.start + 1, ...replacement);
  return {
    next,
    changedFrom: span.start,
    changedTo: span.start + Math.max(0, replacement.length - 1),
  };
}

function lineChange(params: {
  file: FileEditContext;
  before: readonly string[];
  after: readonly string[];
  trailingNewline: boolean;
  changedFrom: number;
  changedTo: number;
  summary: string;
  notes: string[];
}): Resolution {
  const nextText = joinLines(params.after, params.trailingNewline);
  const warnings = [
    bracketWarning(params.file.text, nextText),
    isMarkdown(params.file.path) ? fenceWarning(params.before, params.after) : undefined,
  ].filter((line): line is string => line !== undefined);
  return {
    ok: true,
    changes: [
      {
        path: params.file.path,
        next: nextText,
        summary: params.summary,
        notes: [...params.notes, contextWindow(params.after, params.changedFrom, params.changedTo)],
        warnings,
      },
    ],
  };
}

function relaxedNote(span: Span): string[] {
  if (!span.relaxed) return [];
  const where =
    span.end > span.start ? `L${span.start + 1}-L${span.end + 1}` : `L${span.start + 1}`;
  return [`matched ${where} (whitespace relaxed)`];
}

function replaceSpan(
  edit: Extract<TextEdit, { kind: "anchor" | "range" }>,
  file: FileEditContext,
  notes: string[],
): Resolution {
  const { lines, trailingNewline } = splitLines(file.text);
  const endAnchor = edit.kind === "range" ? edit.endAnchor : undefined;
  const span = resolveSpan(file, lines, edit.anchor, endAnchor, edit.occurrence);
  if ("error" in span) return refuse(span.error);
  const fence = fenceRefusal(file, lines, span);
  if (fence !== undefined) return refuse(fence);

  const replacement = edit.text.split("\n");
  const { next, changedFrom, changedTo } = splice(lines, span, replacement);
  return lineChange({
    file,
    before: lines,
    after: next,
    trailingNewline,
    changedFrom,
    changedTo,
    summary: `replaced ${spanDescription(lines, span)} with ${replacement.length} line(s)`,
    notes: [...notes, ...relaxedNote(span)],
  });
}

function deleteSpan(
  edit: Extract<TextEdit, { kind: "delete" }>,
  file: FileEditContext,
  notes: string[],
): Resolution {
  const { lines, trailingNewline } = splitLines(file.text);
  const span = resolveSpan(file, lines, edit.anchor, edit.endAnchor, edit.occurrence);
  if ("error" in span) return refuse(span.error);
  const fence = fenceRefusal(file, lines, span);
  if (fence !== undefined) return refuse(fence);

  const summary = `deleted ${spanDescription(lines, span)}`;
  const { next, changedFrom, changedTo } = splice(lines, span, undefined);
  return lineChange({
    file,
    before: lines,
    after: next,
    trailingNewline,
    changedFrom,
    changedTo,
    summary,
    notes: [...notes, ...relaxedNote(span)],
  });
}

/** `insert` addresses the line to insert after; the file ends are named, not numbered. */
const INSERT_START = "@start";
const INSERT_END = "@end";

function insertLines(
  edit: Extract<TextEdit, { kind: "insert" }>,
  file: FileEditContext,
  notes: string[],
): Resolution {
  const { lines, trailingNewline } = splitLines(file.text);
  const added = edit.text.split("\n");

  let after: number;
  let where: string;
  let relaxed: string[] = [];
  if (edit.anchor === INSERT_START) {
    after = -1;
    where = "at the start of the file";
  } else if (edit.anchor === INSERT_END) {
    after = lines.length - 1;
    where = "at the end of the file";
  } else {
    const span = resolveSpan(file, lines, edit.anchor, undefined, edit.occurrence);
    if ("error" in span) return refuse(span.error);
    after = span.start;
    where = `after ${spanDescription(lines, span)}`;
    relaxed = relaxedNote(span);
  }

  const next = [...lines];
  next.splice(after + 1, 0, ...added);
  return lineChange({
    file,
    before: lines,
    after: next,
    trailingNewline,
    changedFrom: after + 1,
    changedTo: after + added.length,
    summary: `inserted ${added.length} line(s) ${where}`,
    notes: [...notes, ...relaxed],
  });
}

/**
 * Resolve one text edit against the file. Routing decides first, so the kind
 * that runs is the kind the file on disk allows: an absent file plus `rewrite`
 * is written as a `create` with the reroute in the receipt, and every refusal
 * names a kind that works.
 */
export function resolveTextEdit(edit: TextEdit, file: FileEditContext): Resolution {
  const decision = route(edit.kind, file.path, file.existed);
  if (decision.action === "reject") return refuse(decision.message);
  const notes = decision.action === "reroute" ? [decision.note] : [];
  const rerouted = decision.action === "reroute";

  switch (edit.kind) {
    case "create":
      return createFile(file.path, edit.content, notes);
    case "rewrite":
      return rerouted ? createFile(file.path, edit.content, notes) : rewriteFile(edit, file, notes);
    case "deleteFile":
      return deleteWholeFile(edit, file, notes);
    case "anchor":
    case "range":
      return replaceSpan(edit, file, notes);
    case "insert":
      return insertLines(edit, file, notes);
    case "delete":
      return deleteSpan(edit, file, notes);
  }
}
