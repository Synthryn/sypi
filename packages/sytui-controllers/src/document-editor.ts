import {
  MAX_DOCUMENT_LENGTH,
  MAX_DOCUMENT_WINDOW_LENGTH,
  MAX_DOCUMENT_WINDOW_LINES,
  DocumentInputError,
  DocumentSource,
  describeDocumentCause,
  documentError,
  failure,
  success,
  type DocumentError,
  type DocumentErrorCode,
  type DocumentLine,
  type DocumentLineRange,
  type DocumentLineWindow,
  type DocumentReadOptions,
  type DocumentRange,
  type DocumentRangeWindow,
  type DocumentResult,
  type DocumentSourceInput,
  type DocumentSourceOptions,
  type DocumentVersion,
} from "./document-source.ts";
import {
  checkedLineRange,
  checkedRange,
  buildLineEdits,
  countNewlines,
  compactPieces,
  expectationFromOptions,
  readDocumentGraphemeWindow,
  normalizeExpectation,
  normalizeEdits,
  mapLineRangeToSource,
  rejectOverlappingEdits,
  splitWindowLines,
  utf8ByteLength,
  validateEditBoundaries,
  type DocumentExpectation,
  type DocumentLineEdit,
  type NormalizedDocumentEdit,
  type DocumentPiece,
} from "./document-editor-helpers.ts";
import {
  applyDocumentLineMapEdit,
  createDocumentLineMap,
  readDocumentLineMapWindow,
  type DocumentLineMapSegment,
} from "./document-editor-lines.ts";

export const MAX_DOCUMENT_EDITS = 4_096;
export const MAX_DOCUMENT_INSERT_LENGTH = MAX_DOCUMENT_WINDOW_LENGTH;
export const MAX_DOCUMENT_INSERTED_BYTES = 16 * MAX_DOCUMENT_WINDOW_LENGTH;

export interface DocumentEdit {
  readonly range: DocumentRange;
  readonly text?: string;
  readonly insert?: string;
  readonly replacement?: string;
}

export interface DocumentEditBatch extends DocumentReadOptions {
  readonly edits: readonly DocumentEdit[];
}

export interface DocumentEditorControllerOptions {
  readonly source: DocumentSourceInput;
  readonly generation?: bigint;
  readonly revision?: bigint;
  readonly maxWindowLength?: number;
  readonly maxWindowLines?: number;
  readonly maxEdits?: number;
  readonly maxInsertedBytes?: number;
}

export type DocumentEditorOptions = DocumentEditorControllerOptions;

export interface DocumentEditorSnapshot {
  readonly kind: "document-editor";
  readonly generation: bigint;
  readonly revision: bigint;
  readonly status: "active";
  readonly length: number;
  readonly lineCount: number | undefined;
  readonly pieceCount: number;
  /** UTF-8 bytes retained by inserted pieces. */
  readonly insertedBytes: number;
}

export interface DocumentEditorListenerFailure extends DocumentError {
  readonly code: "listener-failed";
}

type Piece = DocumentPiece;

interface EditTransaction {
  readonly pieces: readonly Piece[];
  readonly length: number;
  readonly lineCount: number | undefined;
  readonly insertedBytes: number;
  readonly lineEdits: readonly LineEdit[] | null;
}

type LineEdit = DocumentLineEdit;

export class DocumentEditorController {
  readonly #source: DocumentSource;
  readonly #maxWindowLength: number;
  readonly #maxWindowLines: number;
  readonly #maxEdits: number;
  readonly #maxInsertedBytes: number;
  #pieces: readonly Piece[];
  #length: number;
  #generation: bigint;
  #revision: bigint;
  #lineCount: number | undefined;
  #lineMap: readonly DocumentLineMapSegment[] | null;
  #lineHistory: Array<readonly LineEdit[] | null> = [];
  #lineHistoryIncomplete = false;
  #insertedBytes = 0;
  #snapshot: DocumentEditorSnapshot;
  #listeners: Array<(snapshot: DocumentEditorSnapshot) => void> = [];
  #listenerFailure: DocumentEditorListenerFailure | null = null;
  #disposed = false;

  constructor(source: DocumentSourceInput);
  constructor(
    source: DocumentSourceInput,
    options: Omit<DocumentEditorControllerOptions, "source">,
  );
  constructor(options: DocumentEditorControllerOptions);
  constructor(
    sourceOrOptions: DocumentSourceInput | DocumentEditorControllerOptions,
    suppliedOptions: Omit<DocumentEditorControllerOptions, "source"> = {},
  ) {
    const options = isControllerOptions(sourceOrOptions)
      ? sourceOrOptions
      : { ...suppliedOptions, source: sourceOrOptions };
    this.#source = normalizeSource(options.source);
    this.#maxWindowLength = boundedOption(
      options.maxWindowLength ?? this.#source.maxWindowLength,
      1,
      Math.min(MAX_DOCUMENT_WINDOW_LENGTH, this.#source.maxWindowLength),
      "maxWindowLength",
    );
    this.#maxWindowLines = boundedOption(
      options.maxWindowLines ?? this.#source.maxWindowLines,
      1,
      Math.min(MAX_DOCUMENT_WINDOW_LINES, this.#source.maxWindowLines),
      "maxWindowLines",
    );
    this.#maxEdits = boundedOption(
      options.maxEdits ?? MAX_DOCUMENT_EDITS,
      1,
      MAX_DOCUMENT_EDITS,
      "maxEdits",
    );
    this.#maxInsertedBytes = boundedOption(
      options.maxInsertedBytes ?? MAX_DOCUMENT_INSERTED_BYTES,
      0,
      MAX_DOCUMENT_INSERTED_BYTES,
      "maxInsertedBytes",
    );
    const generation = options.generation ?? this.#source.generation;
    const revision = options.revision ?? this.#source.revision;
    if (!isNonNegativeBigint(generation) || !isNonNegativeBigint(revision)) {
      throw new DocumentInputError("document editor generation and revision must be non-negative");
    }
    if (generation !== this.#source.generation) {
      throw new DocumentInputError("document editor generation must match its source");
    }
    this.#generation = generation;
    this.#revision = revision;
    this.#length = this.#source.length;
    this.#lineCount = this.#source.lineCount;
    this.#lineMap = createDocumentLineMap(this.#lineCount);
    this.#pieces = Object.freeze(
      this.#length === 0 ? [] : [{ kind: "base" as const, start: 0, end: this.#length }],
    );
    this.#snapshot = this.makeSnapshot();
  }

  get source(): DocumentSource {
    return this.#source;
  }

  get snapshot(): DocumentEditorSnapshot {
    return this.#snapshot;
  }

  getSnapshot(): DocumentEditorSnapshot {
    return this.#snapshot;
  }

  get version(): DocumentVersion {
    return Object.freeze({ generation: this.#generation, revision: this.#revision });
  }

  get listenerFailure(): DocumentEditorListenerFailure | null {
    return this.#listenerFailure;
  }

  subscribe(listener: (snapshot: DocumentEditorSnapshot) => void): () => void {
    if (this.#disposed) return () => undefined;
    if (this.#listeners.length >= 4_096) {
      throw new DocumentInputError("at most 4096 document editor listeners are supported");
    }
    this.#listeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.#listeners.indexOf(listener);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  dispose(): DocumentResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#listeners = [];
    return success(null);
  }

  readRange(
    range: DocumentRange,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentRangeWindow> {
    const active = this.active("editor.readRange");
    if (!active.ok) return active;
    const version = this.checkVersion(expected, "editor.readRange");
    if (!version.ok) return version;
    const checked = checkedRange(range, this.#length, this.#maxWindowLength, "editor.readRange");
    if (!checked.ok) return checked;
    const text = this.readCurrentRange(checked.value);
    if (!text.ok) return text;
    return success(
      Object.freeze({
        kind: "range" as const,
        generation: this.#generation,
        revision: this.#revision,
        range: Object.freeze(checked.value),
        text: text.value,
      }),
    );
  }

  readText(range: DocumentRange, expected?: DocumentExpectation): DocumentResult<string> {
    const result = this.readRange(range, expected);
    return result.ok ? success(result.value.text) : result;
  }

  read(range: DocumentRange, expected?: DocumentExpectation): DocumentResult<string> {
    return this.readText(range, expected);
  }

  rangeWindow(
    range: DocumentRange,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentRangeWindow> {
    return this.readRange(range, expected);
  }

  getRangeWindow(
    range: DocumentRange,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentRangeWindow> {
    return this.readRange(range, expected);
  }

  lineWindow(
    range: DocumentLineRange,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentLineWindow> {
    const active = this.active("editor.lineWindow");
    if (!active.ok) return active;
    const version = this.checkVersion(expected, "editor.lineWindow");
    if (!version.ok) return version;
    const checked = checkedLineRange(
      range,
      this.#lineCount,
      this.#maxWindowLines,
      "editor.lineWindow",
    );
    if (!checked.ok) return checked;
    if (checked.value.start === checked.value.end) {
      return success(
        Object.freeze({
          kind: "lines" as const,
          generation: this.#generation,
          revision: this.#revision,
          start: checked.value.start,
          end: checked.value.end,
          lines: Object.freeze([]),
          totalLines: this.#lineCount,
        }),
      );
    }
    const onlyOriginalSourcePiece =
      this.#pieces.length === 1 &&
      this.#pieces[0]?.kind === "base" &&
      this.#pieces[0].start === 0 &&
      this.#pieces[0].end === this.#source.length;
    if (onlyOriginalSourcePiece) {
      const lines = this.#source.lineWindow(checked.value);
      if (!lines.ok) return lines;
      return success(
        Object.freeze({
          ...lines.value,
          generation: this.#generation,
          revision: this.#revision,
        }),
      );
    }
    return this.readEditedLineWindow(checked.value);
  }

  getLineWindow(
    range: DocumentLineRange,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentLineWindow> {
    return this.lineWindow(range, expected);
  }

  readLineWindow(
    start: number,
    count: number,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentLineWindow> {
    if (!isBoundedInteger(count, 0, this.#maxWindowLines)) {
      return failure(
        documentError(
          "invalid-input",
          "editor.readLineWindow",
          [`a line count between 0 and ${this.#maxWindowLines}`],
          [String(count)],
          "request a bounded non-negative line count",
        ),
      );
    }
    if (!isBoundedInteger(start, 0, MAX_DOCUMENT_LENGTH + 1)) {
      return failure(
        documentError(
          "invalid-input",
          "editor.readLineWindow",
          ["a non-negative line start"],
          [String(start)],
          "request a non-negative line start",
        ),
      );
    }
    return this.lineWindow({ start, end: start + count }, expected);
  }

  applyEdits(
    edits: readonly DocumentEdit[],
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentEditorSnapshot>;
  applyEdits(batch: DocumentEditBatch): DocumentResult<DocumentEditorSnapshot>;
  applyEdits(
    editsOrBatch: readonly DocumentEdit[] | DocumentEditBatch,
    suppliedExpected?: DocumentExpectation,
  ): DocumentResult<DocumentEditorSnapshot> {
    const active = this.active("editor.applyEdits");
    if (!active.ok) return active;
    const prepared = this.prepareEdits(editsOrBatch, suppliedExpected);
    if (!prepared.ok) return prepared;
    if (prepared.value.length === 0) return success(this.#snapshot);
    const transaction = this.buildTransaction(prepared.value);
    if (!transaction.ok) return transaction;
    if (transaction.value === null) return success(this.#snapshot);
    this.#pieces = transaction.value.pieces;
    this.#length = transaction.value.length;
    this.#lineCount = transaction.value.lineCount;
    if (this.#lineMap !== null && transaction.value.lineEdits !== null) {
      let lineMap = this.#lineMap;
      for (const lineEdit of transaction.value.lineEdits) {
        lineMap = applyDocumentLineMapEdit(lineMap, lineEdit);
      }
      this.#lineMap = lineMap;
    } else if (transaction.value.lineEdits === null) {
      // A failed newline count makes every prior source checkpoint suspect.
      // Drop it rather than allowing the legacy history mapper to reuse stale
      // source lines after an edit.
      this.#lineMap = null;
    }
    this.#insertedBytes = transaction.value.insertedBytes;
    this.#lineHistory.push(transaction.value.lineEdits);
    if (transaction.value.lineEdits === null) this.#lineHistoryIncomplete = true;
    if (this.#lineHistory.length > MAX_DOCUMENT_EDITS) {
      this.#lineHistory.shift();
      this.#lineHistoryIncomplete = true;
    }
    this.#revision += 1n;
    this.#snapshot = this.makeSnapshot();
    this.notify();
    return success(this.#snapshot);
  }

  edit(edit: DocumentEdit, expected?: DocumentExpectation): DocumentResult<DocumentEditorSnapshot> {
    return this.applyEdits([edit], expected);
  }

  replace(
    range: DocumentRange,
    text: string,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentEditorSnapshot> {
    return this.applyEdits([{ range, text }], expected);
  }

  insert(
    offset: number,
    text: string,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentEditorSnapshot> {
    return this.replace({ start: offset, end: offset }, text, expected);
  }

  delete(
    range: DocumentRange,
    expected?: DocumentExpectation,
  ): DocumentResult<DocumentEditorSnapshot> {
    return this.replace(range, "", expected);
  }

  private active(operation: string): DocumentResult<true> {
    return this.#disposed
      ? failure(
          documentError(
            "disposed",
            operation,
            ["an active document editor"],
            ["disposed"],
            "create a new document editor before dispatching work",
          ),
        )
      : success(true);
  }

  private checkVersion(expected: DocumentExpectation, operation: string): DocumentResult<true> {
    const normalized = normalizeExpectation(expected);
    if (!normalized.ok) return normalized;
    if (
      normalized.value.expectedGeneration !== undefined &&
      normalized.value.expectedGeneration !== this.#generation
    ) {
      return failure(
        documentError(
          "stale-generation",
          operation,
          [String(this.#generation)],
          [String(normalized.value.expectedGeneration)],
          "refresh the document generation before retrying",
        ),
      );
    }
    if (
      normalized.value.expectedRevision !== undefined &&
      normalized.value.expectedRevision !== this.#revision
    ) {
      return failure(
        documentError(
          "stale-revision",
          operation,
          [String(this.#revision)],
          [String(normalized.value.expectedRevision)],
          "refresh the document snapshot before retrying",
        ),
      );
    }
    return success(true);
  }

  private prepareEdits(
    editsOrBatch: readonly DocumentEdit[] | DocumentEditBatch,
    suppliedExpected: DocumentExpectation,
  ): DocumentResult<readonly NormalizedDocumentEdit[]> {
    let edits: readonly DocumentEdit[];
    let expected: DocumentExpectation;
    if ("edits" in editsOrBatch) {
      if (suppliedExpected !== undefined) {
        return failure(
          documentError(
            "invalid-input",
            "editor.applyEdits",
            ["one expected version, supplied either in the batch or as the second argument"],
            ["two expected versions"],
            "provide the expected generation and revision once",
          ),
        );
      }
      edits = editsOrBatch.edits;
      expected = expectationFromOptions(editsOrBatch);
    } else {
      edits = editsOrBatch;
      expected = suppliedExpected;
    }
    const version = this.checkVersion(expected, "editor.applyEdits");
    if (!version.ok) return version;
    if (!Array.isArray(edits) || edits.length > this.#maxEdits) {
      return failure(
        documentError(
          "limit-exceeded",
          "editor.applyEdits",
          [`at most ${this.#maxEdits} edits`],
          [String(edits?.length ?? "not-an-array")],
          "split the edit batch into bounded transactions",
        ),
      );
    }
    const normalized = normalizeEdits(
      edits,
      this.#length,
      this.#maxInsertedBytes,
      MAX_DOCUMENT_INSERT_LENGTH,
    );
    if (!normalized.ok) return normalized;
    const sorted = normalized.value.toSorted((left, right) => left.range.start - right.range.start);
    const boundaries = validateEditBoundaries(
      sorted,
      this.#length,
      (range) => this.readCurrentRange(range),
      (offset) =>
        readDocumentGraphemeWindow(offset, this.#length, this.#maxWindowLength, (range) =>
          this.readCurrentRange(range),
        ),
    );
    if (!boundaries.ok) return boundaries;
    if (sorted.length < 2) return success(sorted);
    return rejectOverlappingEdits(sorted);
  }

  private buildTransaction(
    edits: readonly NormalizedDocumentEdit[],
  ): DocumentResult<EditTransaction | null> {
    if (this.isNoOp(edits)) return success(null);
    const deletedNewlines: Array<number | undefined> = [];
    for (const edit of edits) {
      const count = this.countCurrentNewlines(edit.range);
      if (!count.ok && count.error.code !== "limit-exceeded") return count;
      deletedNewlines.push(count.ok ? count.value : undefined);
    }
    const nextPieces = this.buildPieces(edits);
    const nextLength =
      this.#length +
      edits.reduce((sum, edit) => sum + edit.text.length - (edit.range.end - edit.range.start), 0);
    if (!isBoundedInteger(nextLength, 0, MAX_DOCUMENT_LENGTH)) {
      return failure(
        documentError(
          "limit-exceeded",
          "editor.applyEdits",
          [`a document no longer than ${MAX_DOCUMENT_LENGTH}`],
          [String(nextLength)],
          "reduce the replacement or split the document",
        ),
      );
    }
    const lineCount = this.nextLineCount(edits, deletedNewlines, nextLength);
    const lineEdits = buildLineEdits(edits, deletedNewlines, this.#lineCount, (range) =>
      this.countCurrentNewlines(range),
    );
    const pieces = Object.freeze(compactPieces(nextPieces));
    const insertedBytes = pieces.reduce(
      (sum, piece) => (piece.kind === "inserted" ? sum + utf8ByteLength(piece.text) : sum),
      0,
    );
    if (insertedBytes > this.#maxInsertedBytes) {
      return failure(
        documentError(
          "limit-exceeded",
          "editor.applyEdits",
          [`at most ${this.#maxInsertedBytes} inserted UTF-8 bytes`],
          [String(insertedBytes)],
          "reduce retained inserted text or raise maxInsertedBytes",
        ),
      );
    }
    return success({ pieces, length: nextLength, lineCount, insertedBytes, lineEdits });
  }

  private isNoOp(edits: readonly NormalizedDocumentEdit[]): boolean {
    for (const edit of edits) {
      if (edit.range.start === edit.range.end && edit.text.length === 0) continue;
      const current = this.readCurrentRange(edit.range);
      if (!current.ok || current.value !== edit.text) return false;
    }
    return true;
  }

  private buildPieces(edits: readonly NormalizedDocumentEdit[]): Piece[] {
    const pieces: Piece[] = [];
    let cursor = 0;
    for (const edit of edits) {
      this.appendPieceSlice(pieces, cursor, edit.range.start);
      if (edit.text.length > 0) pieces.push(Object.freeze({ kind: "inserted", text: edit.text }));
      cursor = edit.range.end;
    }
    this.appendPieceSlice(pieces, cursor, this.#length);
    return pieces;
  }

  private nextLineCount(
    edits: readonly NormalizedDocumentEdit[],
    deletedNewlines: readonly (number | undefined)[],
    nextLength: number,
  ): number | undefined {
    let lineCount = this.#lineCount;
    if (lineCount === undefined) return undefined;
    for (let index = 0; index < edits.length; index += 1) {
      const deleted = deletedNewlines[index];
      const edit = edits[index];
      if (deleted === undefined || edit === undefined) return undefined;
      lineCount += countNewlines(edit.text) - deleted;
    }
    if (nextLength === 0) return 0;
    return Math.max(1, lineCount);
  }

  private readCurrentRange(range: DocumentRange): DocumentResult<string> {
    let output = "";
    let cursor = 0;
    for (const piece of this.#pieces) {
      const size = piece.kind === "base" ? piece.end - piece.start : piece.text.length;
      const pieceStart = cursor;
      const pieceEnd = cursor + size;
      const start = Math.max(range.start, pieceStart);
      const end = Math.min(range.end, pieceEnd);
      if (start < end) {
        if (piece.kind === "base") {
          const read = this.#source.readRange({
            start: piece.start + start - pieceStart,
            end: piece.start + end - pieceStart,
          });
          if (!read.ok) return read;
          output += read.value;
        } else {
          output += piece.text.slice(start - pieceStart, end - pieceStart);
        }
      }
      cursor = pieceEnd;
      if (cursor >= range.end) break;
    }
    return success(output);
  }

  private countCurrentNewlines(range: DocumentRange): DocumentResult<number> {
    let count = 0;
    let cursor = 0;
    for (const piece of this.#pieces) {
      const size = piece.kind === "base" ? piece.end - piece.start : piece.text.length;
      const pieceStart = cursor;
      const pieceEnd = cursor + size;
      const start = Math.max(range.start, pieceStart);
      const end = Math.min(range.end, pieceEnd);
      if (start < end) {
        if (piece.kind === "base") {
          const sourceCount = this.#source.countNewlines({
            start: piece.start + start - pieceStart,
            end: piece.start + end - pieceStart,
          });
          if (!sourceCount.ok) return sourceCount;
          count += sourceCount.value;
        } else {
          count += countNewlines(piece.text, start - pieceStart, end - pieceStart);
        }
      }
      cursor = pieceEnd;
      if (cursor >= range.end) break;
    }
    return success(count);
  }

  private appendPieceSlice(target: Piece[], start: number, end: number): void {
    if (start >= end) return;
    let cursor = 0;
    for (const piece of this.#pieces) {
      const size = piece.kind === "base" ? piece.end - piece.start : piece.text.length;
      const pieceStart = cursor;
      const pieceEnd = cursor + size;
      const overlapStart = Math.max(start, pieceStart);
      const overlapEnd = Math.min(end, pieceEnd);
      if (overlapStart < overlapEnd) {
        if (piece.kind === "base") {
          target.push(
            Object.freeze({
              kind: "base",
              start: piece.start + overlapStart - pieceStart,
              end: piece.start + overlapEnd - pieceStart,
            }),
          );
        } else {
          target.push(
            Object.freeze({
              kind: "inserted",
              text: piece.text.slice(overlapStart - pieceStart, overlapEnd - pieceStart),
            }),
          );
        }
      }
      cursor = pieceEnd;
      if (cursor >= end) break;
    }
  }

  private readEditedLineWindow(range: DocumentLineRange): DocumentResult<DocumentLineWindow> {
    const mappedByCheckpoint = readDocumentLineMapWindow(
      this.#lineMap,
      range,
      this.#source,
      this.#generation,
      this.#revision,
      this.#lineCount,
    );
    if (mappedByCheckpoint !== undefined) return mappedByCheckpoint;
    const mapped =
      this.#lineMap === null && !this.#lineHistoryIncomplete
        ? mapLineRangeToSource(range, this.#lineHistory)
        : undefined;
    if (mapped !== undefined) {
      const source = this.#source.lineWindow(mapped);
      if (source.ok) {
        return success(
          Object.freeze({
            ...source.value,
            generation: this.#generation,
            revision: this.#revision,
            start: range.start,
            end: range.end,
            lines: Object.freeze(
              source.value.lines.map((line, index) =>
                Object.freeze({ ...line, index: range.start + index, range: null }),
              ),
            ),
            totalLines: this.#lineCount,
          }),
        );
      }
    }
    const scanLimit = Math.min(this.#length, MAX_DOCUMENT_WINDOW_LENGTH);
    const read = this.readCurrentRange({ start: 0, end: scanLimit });
    if (!read.ok) return read;
    const lines = splitWindowLines(read.value, range, scanLimit === this.#length);
    if (!lines.ok) return lines;
    return success(
      Object.freeze({
        kind: "lines" as const,
        generation: this.#generation,
        revision: this.#revision,
        start: range.start,
        end: range.end,
        lines: Object.freeze(lines.value),
        totalLines: this.#lineCount,
      }),
    );
  }

  private makeSnapshot(): DocumentEditorSnapshot {
    return Object.freeze({
      kind: "document-editor" as const,
      generation: this.#generation,
      revision: this.#revision,
      status: "active" as const,
      length: this.#length,
      lineCount: this.#lineCount,
      pieceCount: this.#pieces.length,
      insertedBytes: this.#insertedBytes,
    });
  }

  private notify(): void {
    const listeners = this.#listeners.slice();
    for (const listener of listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        this.#listenerFailure ??= Object.freeze({
          ...documentError(
            "listener-failed",
            "editor.notify",
            ["a non-throwing subscriber"],
            [describeDocumentCause(cause)],
            "repair or remove the subscriber before dispatching again",
          ),
          code: "listener-failed" as const,
        });
        const index = this.#listeners.indexOf(listener);
        if (index >= 0) this.#listeners.splice(index, 1);
      }
    }
  }
}

function normalizeSource(source: DocumentSourceInput): DocumentSource {
  return source instanceof DocumentSource ? source : new DocumentSource(source);
}

function isControllerOptions(
  value: DocumentSourceInput | DocumentEditorControllerOptions,
): value is DocumentEditorControllerOptions {
  return typeof value === "object" && value !== null && "source" in value;
}

function boundedOption(value: number, minimum: number, maximum: number, label: string): number {
  if (!isBoundedInteger(value, minimum, maximum)) {
    throw new DocumentInputError(
      `${label} must be a bounded integer between ${minimum} and ${maximum}`,
    );
  }
  return value;
}

function isBoundedInteger(value: number, minimum: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isNonNegativeBigint(value: bigint): boolean {
  return value >= 0n;
}

export type {
  DocumentExpectation,
  DocumentError,
  DocumentErrorCode,
  DocumentLine,
  DocumentLineRange,
  DocumentLineWindow,
  DocumentRange,
  DocumentRangeWindow,
  DocumentResult,
  DocumentSourceInput,
  DocumentSourceOptions,
  DocumentVersion,
};
