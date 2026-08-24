import {
  MAX_DOCUMENT_LENGTH,
  documentError,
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

export type DocumentExpectation =
  | DocumentReadOptions
  | Partial<DocumentVersion>
  | bigint
  | undefined;

export type DocumentPiece =
  | Readonly<{ readonly kind: "base"; readonly start: number; readonly end: number }>
  | Readonly<{ readonly kind: "inserted"; readonly text: string }>;

export interface NormalizedDocumentEdit extends DocumentEdit {
  readonly text: string;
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
    insertedBytes += text.length;
    if (insertedBytes > maxInsertedBytes) {
      return failure(
        documentError(
          "limit-exceeded",
          "editor.applyEdits",
          [`at most ${maxInsertedBytes} inserted UTF-16 code units`],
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
