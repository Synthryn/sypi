import {
  MAX_DOCUMENT_LENGTH,
  MAX_DOCUMENT_WINDOW_LENGTH,
  documentError,
  describeDocumentCause,
  failure,
  success,
  type DocumentLine,
  type DocumentLineRange,
  type DocumentReadOptions,
  type DocumentResult,
  type DocumentRange,
  type DocumentVersion,
} from "./document-source.ts";
import type { DocumentEdit, DocumentEditBatch } from "./document-editor.ts";
import { graphemeBoundaries } from "./text-input-graphemes.ts";

const TEXT_ENCODER = new TextEncoder();
const MIN_GRAPHEME_CONTEXT_LENGTH = 64;

export type DocumentExpectation =
  | DocumentReadOptions
  | Partial<DocumentVersion>
  | bigint
  | undefined;

export type DocumentPiece =
  | Readonly<{ readonly kind: "base"; readonly start: number; readonly end: number }>
  | Readonly<{ readonly kind: "inserted"; readonly text: string }>;

export interface DocumentLineEdit {
  readonly afterStartLine: number;
  readonly afterEndLine: number;
  readonly delta: number;
  readonly deletedLines: number;
  readonly insertedLines: number;
}

export interface DocumentGraphemeWindow {
  readonly start: number;
  readonly end: number;
  readonly boundaries: readonly number[];
}

export interface NormalizedDocumentEdit extends DocumentEdit {
  readonly text: string;
}

export function readDocumentGraphemeWindow(
  offset: number,
  length: number,
  maxWindowLength: number,
  readRange: (range: DocumentRange) => DocumentResult<string>,
): DocumentResult<DocumentGraphemeWindow> {
  const half = Math.max(1, Math.floor(maxWindowLength / 2));
  let start = Math.max(0, Math.min(offset - half, Math.max(0, length - maxWindowLength)));
  let end = Math.min(length, start + maxWindowLength);
  const contextLimit = Math.min(
    MAX_DOCUMENT_WINDOW_LENGTH,
    Math.max(MIN_GRAPHEME_CONTEXT_LENGTH, maxWindowLength * 4),
  );
  try {
    const initial = readRange({ start, end });
    if (!initial.ok) return initial;
    let value = initial.value;
    let boundaries = graphemeBoundaries(value);
    const leftProbe = probeGraphemeEdge(
      value,
      start,
      end,
      length,
      maxWindowLength,
      "left",
      readRange,
    );
    if (!leftProbe.ok) return leftProbe;
    const rightProbe = probeGraphemeEdge(
      value,
      start,
      end,
      length,
      maxWindowLength,
      "right",
      readRange,
    );
    if (!rightProbe.ok) return rightProbe;
    let leftStable = leftProbe.value;
    let rightStable = rightProbe.value;
    while (!leftStable || !rightStable) {
      if (!leftStable && start > 0) {
        const previousStart = start;
        const room = contextLimit - (end - start);
        if (room <= 0) return graphemeBoundaryFailure(offset);
        const nextStart = Math.max(0, start - Math.min(maxWindowLength, room));
        const prefix = readRange({ start: nextStart, end: start });
        if (!prefix.ok) return prefix;
        value = prefix.value + value;
        start = nextStart;
        boundaries = graphemeBoundaries(value);
        leftStable =
          start === 0 ||
          (!hasPotentialGraphemeEdge(value, "left") &&
            hasBoundary(boundaries, previousStart - start));
      } else {
        leftStable = true;
      }

      if (!rightStable && end < length) {
        const previousEnd = end;
        const room = contextLimit - (end - start);
        if (room <= 0) return graphemeBoundaryFailure(offset);
        const nextEnd = Math.min(length, end + Math.min(maxWindowLength, room));
        const suffix = readRange({ start: end, end: nextEnd });
        if (!suffix.ok) return suffix;
        value += suffix.value;
        end = nextEnd;
        boundaries = graphemeBoundaries(value);
        rightStable =
          end === length ||
          (!hasPotentialGraphemeEdge(value, "right") &&
            hasBoundary(boundaries, previousEnd - start));
      } else {
        rightStable = true;
      }
    }

    const local = offset - start;
    if (!hasBoundary(boundaries, local)) return graphemeBoundaryFailure(offset);
    return success({ start, end, boundaries });
  } catch (cause: unknown) {
    return failure(
      documentError(
        "invalid-input",
        "editor.applyEdits",
        ["well-formed Unicode text"],
        [describeDocumentCause(cause)],
        "repair the document text before editing",
      ),
    );
  }
}

function graphemeBoundaryFailure(offset: number): DocumentResult<DocumentGraphemeWindow> {
  return failure(
    documentError(
      "invalid-input",
      "editor.applyEdits",
      ["edit endpoints aligned to Unicode grapheme boundaries"],
      [String(offset)],
      "move the range endpoint before or after the complete grapheme",
    ),
  );
}

function probeGraphemeEdge(
  value: string,
  start: number,
  end: number,
  length: number,
  maxWindowLength: number,
  side: "left" | "right",
  readRange: (range: DocumentRange) => DocumentResult<string>,
): DocumentResult<boolean> {
  if (side === "left" && start === 0) return success(true);
  if (side === "right" && end === length) return success(true);

  if (hasPotentialGraphemeEdge(value, side)) return success(false);

  const probeLength = Math.min(2, maxWindowLength);
  const probeRange =
    side === "left"
      ? { start: Math.max(0, start - probeLength), end: start }
      : { start: end, end: Math.min(length, end + probeLength) };
  const probe = readRange(probeRange);
  if (!probe.ok) return probe;
  const edgeContext =
    side === "left"
      ? probe.value + value.slice(0, MIN_GRAPHEME_CONTEXT_LENGTH)
      : value.slice(Math.max(0, value.length - MIN_GRAPHEME_CONTEXT_LENGTH)) + probe.value;
  const boundaries = graphemeBoundaries(edgeContext);
  const boundary = side === "left" ? probe.value.length : edgeContext.length - probe.value.length;
  return success(hasBoundary(boundaries, boundary));
}

function isGraphemeExtend(codePoint: number | undefined): boolean {
  if (codePoint === undefined) return false;
  return (
    (codePoint >= 0x300 && codePoint <= 0x36f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f)
  );
}

function isRegionalIndicator(codePoint: number | undefined): boolean {
  return codePoint !== undefined && codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}

function hasPotentialGraphemeEdge(value: string, side: "left" | "right"): boolean {
  const edgeCodeUnit = side === "left" ? value.charCodeAt(0) : value.charCodeAt(value.length - 1);
  if (
    (side === "left" && edgeCodeUnit >= 0xdc00 && edgeCodeUnit <= 0xdfff) ||
    (side === "right" && edgeCodeUnit >= 0xd800 && edgeCodeUnit <= 0xdbff)
  ) {
    return true;
  }
  const edgeCodePoint =
    side === "left"
      ? value.codePointAt(0)
      : (value.codePointAt(Math.max(0, value.length - 2)) ?? edgeCodeUnit);
  // Regional-indicator pairing depends on the parity of the run outside the
  // bounded window. Treat either edge as unstable until a definitive boundary
  // or the strict context limit is reached; failing closed is safer than
  // splitting a flag grapheme.
  return (
    edgeCodePoint === 0x200d ||
    isGraphemeExtend(edgeCodePoint) ||
    isRegionalIndicator(edgeCodePoint)
  );
}

export function normalizeEdits(
  edits: readonly DocumentEdit[],
  length: number,
  maxInsertedBytes: number,
  maxReplacementLength: number,
): DocumentResult<readonly NormalizedDocumentEdit[]> {
  const normalized: NormalizedDocumentEdit[] = [];
  let insertedBytes = 0;
  for (const edit of edits) {
    if (edit === null || typeof edit !== "object") {
      return failure(
        documentError(
          "invalid-input",
          "editor.applyEdits",
          ["bounded edit objects"],
          ["non-object edit"],
          "provide an edit with a UTF-16 range and replacement text",
        ),
      );
    }
    const checked = checkedRange(edit.range, length, length, "editor.applyEdits");
    if (!checked.ok) return checked;
    const supplied = [edit.text, edit.insert, edit.replacement].filter(
      (value): value is string => value !== undefined,
    );
    if (supplied.length > 1 || (supplied[0] !== undefined && typeof supplied[0] !== "string")) {
      return failure(
        documentError(
          "invalid-input",
          "editor.applyEdits",
          ["one replacement string"],
          ["multiple or invalid replacement strings"],
          "set exactly one of text, insert, or replacement",
        ),
      );
    }
    const text = supplied[0] ?? "";
    if (!isWellFormedText(text)) {
      return failure(
        documentError(
          "invalid-input",
          "editor.applyEdits",
          ["replacement text without lone UTF-16 surrogates"],
          ["unpaired surrogate"],
          "encode a complete Unicode scalar value in the replacement",
        ),
      );
    }
    if (text.length > maxReplacementLength) {
      return failure(
        documentError(
          "limit-exceeded",
          "editor.applyEdits",
          [`replacement text no longer than ${maxReplacementLength}`],
          [String(text.length)],
          "split the replacement into bounded edits",
        ),
      );
    }
    insertedBytes += utf8ByteLength(text);
    if (insertedBytes > maxInsertedBytes) {
      return failure(
        documentError(
          "limit-exceeded",
          "editor.applyEdits",
          [`at most ${maxInsertedBytes} inserted UTF-8 bytes`],
          [String(insertedBytes)],
          "split the edit batch into bounded transactions",
        ),
      );
    }
    normalized.push(Object.freeze({ ...edit, range: Object.freeze(checked.value), text }));
  }
  return success(Object.freeze(normalized));
}

export function splitWindowLines(
  text: string,
  range: DocumentLineRange,
  complete: boolean,
): DocumentResult<readonly DocumentLine[]> {
  const lines: DocumentLine[] = [];
  let line = 0;
  let start = 0;
  for (let cursor = 0; cursor <= text.length; cursor += 1) {
    const atEnd = cursor === text.length;
    if (atEnd && !complete) break;
    if (!atEnd && text.charCodeAt(cursor) !== 10) continue;
    if (line >= range.start && line < range.end) {
      const contentEnd = cursor > start && text.charCodeAt(cursor - 1) === 13 ? cursor - 1 : cursor;
      lines.push({
        index: line,
        range: { start, end: contentEnd },
        text: text.slice(start, contentEnd),
      });
    }
    line += 1;
    start = cursor + 1;
    if (line >= range.end) break;
  }
  if (!complete && line < range.end) {
    return failure(
      documentError(
        "limit-exceeded",
        "editor.lineWindow",
        ["a line window within the bounded source scan"],
        [String(range.start)],
        "provide a source line reader for windows beyond the first bounded scan",
      ),
    );
  }
  return success(Object.freeze(lines));
}

export function countNewlines(text: string, start = 0, end = text.length): number {
  let count = 0;
  for (let index = start; index < end; index += 1) {
    if (text.charCodeAt(index) === 10) count += 1;
  }
  return count;
}

export function utf8ByteLength(text: string): number {
  return TEXT_ENCODER.encode(text).byteLength;
}

export function mapLineRangeToSource(
  range: DocumentLineRange,
  history: readonly (readonly DocumentLineEdit[] | null)[],
): DocumentLineRange | undefined {
  let start = range.start;
  let end = range.end;
  for (let transactionIndex = history.length - 1; transactionIndex >= 0; transactionIndex -= 1) {
    const transaction = history[transactionIndex];
    if (transaction === null || transaction === undefined) return undefined;
    for (let editIndex = transaction.length - 1; editIndex >= 0; editIndex -= 1) {
      const edit = transaction[editIndex];
      if (edit === undefined) continue;
      const changedLines = edit.afterEndLine - edit.afterStartLine;
      if (start > edit.afterEndLine || (start === edit.afterEndLine && changedLines > 0)) {
        start -= edit.delta;
        end -= edit.delta;
      } else if (end <= edit.afterStartLine) {
        continue;
      } else {
        return undefined;
      }
    }
  }
  return { start, end };
}

export function rejectOverlappingEdits(
  edits: readonly NormalizedDocumentEdit[],
): DocumentResult<readonly NormalizedDocumentEdit[]> {
  for (let index = 1; index < edits.length; index += 1) {
    const previous = edits[index - 1];
    const current = edits[index];
    if (previous === undefined || current === undefined) continue;
    if (current.range.start < previous.range.end) {
      return failure(
        documentError(
          "invalid-input",
          "editor.applyEdits",
          ["non-overlapping edit ranges"],
          [
            `${String(previous.range.start)}..${String(previous.range.end)} overlaps ${String(current.range.start)}..${String(current.range.end)}`,
          ],
          "sort and merge overlapping edits before dispatching one transaction",
        ),
      );
    }
  }
  return success(edits);
}

export function validateEditBoundaries(
  edits: readonly NormalizedDocumentEdit[],
  length: number,
  readRange: (range: DocumentRange) => DocumentResult<string>,
  readGraphemeWindow?: (offset: number) => DocumentResult<DocumentGraphemeWindow>,
): DocumentResult<true> {
  const checked = new Set<number>();
  for (const edit of edits) {
    for (const offset of [edit.range.start, edit.range.end]) {
      if (offset === 0 || offset === length || checked.has(offset)) continue;
      checked.add(offset);
      const pair = readRange({ start: offset - 1, end: offset + 1 });
      if (!pair.ok) return failure(pair.error);
      const before = pair.value.charCodeAt(0);
      const after = pair.value.charCodeAt(1);
      if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
        return failure(
          documentError(
            "invalid-input",
            "editor.applyEdits",
            ["edit endpoints aligned to Unicode scalar boundaries"],
            [String(offset)],
            "move the range endpoint before or after the complete surrogate pair",
          ),
        );
      }
      if (readGraphemeWindow !== undefined) {
        const window = readGraphemeWindow(offset);
        if (!window.ok) return failure(window.error);
        const local = offset - window.value.start;
        if (
          local < 0 ||
          local > window.value.end - window.value.start ||
          !hasBoundary(window.value.boundaries, local)
        ) {
          return failure(
            documentError(
              "invalid-input",
              "editor.applyEdits",
              ["edit endpoints aligned to Unicode grapheme boundaries"],
              [String(offset)],
              "move the range endpoint before or after the complete grapheme",
            ),
          );
        }
      }
    }
  }
  return success(true);
}

export function buildLineEdits(
  edits: readonly NormalizedDocumentEdit[],
  deletedNewlines: readonly (number | undefined)[],
  lineCount: number | undefined,
  countCurrentNewlines: (range: DocumentRange) => DocumentResult<number>,
): readonly DocumentLineEdit[] | null {
  if (lineCount === undefined) return null;
  const lineEdits: DocumentLineEdit[] = [];
  let cumulativeDelta = 0;
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    const deleted = deletedNewlines[index];
    if (edit === undefined || deleted === undefined) return null;
    const start = countCurrentNewlines({ start: 0, end: edit.range.start });
    const end = countCurrentNewlines({ start: 0, end: edit.range.end });
    if (!start.ok || !end.ok) return null;
    const inserted = countNewlines(edit.text);
    lineEdits.push({
      afterStartLine: start.value + cumulativeDelta,
      afterEndLine: end.value + cumulativeDelta - deleted + inserted,
      delta: inserted - deleted,
      deletedLines: deleted,
      insertedLines: inserted,
    });
    cumulativeDelta += inserted - deleted;
  }
  return Object.freeze(lineEdits);
}

function hasBoundary(boundaries: readonly number[], value: number): boolean {
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const boundary = boundaries[middle];
    if (boundary === undefined || boundary >= value) end = middle;
    else start = middle + 1;
  }
  return boundaries[start] === value;
}

export function compactPieces(pieces: readonly DocumentPiece[]): DocumentPiece[] {
  const compacted: DocumentPiece[] = [];
  for (const piece of pieces) {
    const previous = compacted.at(-1);
    if (previous?.kind === "base" && piece.kind === "base" && previous.end === piece.start) {
      compacted[compacted.length - 1] = Object.freeze({
        kind: "base",
        start: previous.start,
        end: piece.end,
      });
    } else if (previous?.kind === "inserted" && piece.kind === "inserted") {
      compacted[compacted.length - 1] = Object.freeze({
        kind: "inserted",
        text: previous.text + piece.text,
      });
    } else {
      compacted.push(piece);
    }
  }
  return compacted;
}

export function expectationFromOptions(options: DocumentEditBatch): DocumentExpectation {
  if (options.expectedGeneration === undefined && options.expectedRevision === undefined)
    return undefined;
  if (options.expectedGeneration !== undefined && options.expectedRevision !== undefined) {
    return { generation: options.expectedGeneration, revision: options.expectedRevision };
  }
  if (options.expectedGeneration !== undefined) return { generation: options.expectedGeneration };
  const revision = options.expectedRevision;
  return revision === undefined ? undefined : { revision };
}

export function normalizeExpectation(
  expected: DocumentExpectation,
): DocumentResult<DocumentReadOptions> {
  if (expected === undefined) return success({});
  if (typeof expected === "bigint") return success({ expectedRevision: expected });
  let generation: bigint | undefined;
  let revision: bigint | undefined;
  if (isDocumentVersionLike(expected)) {
    generation = expected.generation;
    revision = expected.revision;
  } else {
    generation = expected.expectedGeneration;
    revision = expected.expectedRevision;
  }
  if (
    (generation !== undefined && !isNonNegativeBigint(generation)) ||
    (revision !== undefined && !isNonNegativeBigint(revision))
  ) {
    return failure(
      documentError(
        "invalid-input",
        "editor.version",
        ["non-negative bigint generation and revision"],
        ["invalid version"],
        "pass a snapshot generation and revision without narrowing them to numbers",
      ),
    );
  }
  return success({ expectedGeneration: generation, expectedRevision: revision });
}

export function checkedRange(
  value: DocumentRange,
  length: number,
  maximum: number,
  operation: string,
): DocumentResult<DocumentRange> {
  if (
    value === null ||
    typeof value !== "object" ||
    !isBoundedInteger(value.start, 0, length) ||
    !isBoundedInteger(value.end, 0, length)
  ) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        [`a range within [0, ${length}]`],
        ["invalid range"],
        "use integer UTF-16 offsets within the document",
      ),
    );
  }
  if (value.end < value.start) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a non-inverted range"],
        [`${String(value.start)}..${String(value.end)}`],
        "set end greater than or equal to start",
      ),
    );
  }
  if (value.end - value.start > maximum) {
    return failure(
      documentError(
        "limit-exceeded",
        operation,
        [`a range no longer than ${maximum}`],
        [String(value.end - value.start)],
        "request a smaller virtual range window",
      ),
    );
  }
  return success({ start: value.start, end: value.end });
}

export function checkedLineRange(
  value: DocumentLineRange,
  lineCount: number | undefined,
  maximum: number,
  operation: string,
): DocumentResult<DocumentLineRange> {
  const upper = lineCount ?? MAX_DOCUMENT_LENGTH + 1;
  if (
    value === null ||
    typeof value !== "object" ||
    !isBoundedInteger(value.start, 0, upper) ||
    !isBoundedInteger(value.end, 0, upper)
  ) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        [
          lineCount === undefined
            ? "bounded line indexes"
            : `line indexes within [0, ${lineCount}]`,
        ],
        ["invalid line range"],
        "use integer line indexes within the document",
      ),
    );
  }
  if (value.end < value.start) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a non-inverted line range"],
        [`${String(value.start)}..${String(value.end)}`],
        "set end greater than or equal to start",
      ),
    );
  }
  if (value.end - value.start > maximum) {
    return failure(
      documentError(
        "limit-exceeded",
        operation,
        [`at most ${maximum} lines`],
        [String(value.end - value.start)],
        "request a smaller virtual line window",
      ),
    );
  }
  return success({ start: value.start, end: value.end });
}

function isDocumentVersionLike(
  value: DocumentReadOptions | Partial<DocumentVersion>,
): value is Partial<DocumentVersion> {
  return "generation" in value || "revision" in value;
}

function isBoundedInteger(value: number, minimum: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isNonNegativeBigint(value: bigint): boolean {
  return value >= 0n;
}

function isWellFormedText(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}
