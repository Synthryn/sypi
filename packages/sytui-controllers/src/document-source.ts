export const MAX_DOCUMENT_LENGTH = 1_073_741_824;
export const MAX_DOCUMENT_WINDOW_LENGTH = 1_048_576;
export const MAX_DOCUMENT_WINDOW_LINES = 4_096;
export const MAX_DOCUMENT_READ_CHUNK = 65_536;

export type DocumentResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: DocumentError }>;

export type DocumentErrorCode =
  | "disposed"
  | "invalid-input"
  | "limit-exceeded"
  | "listener-failed"
  | "source-failed"
  | "stale-generation"
  | "stale-revision"
  | "unsupported";

export interface DocumentError {
  readonly code: DocumentErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export class DocumentInputError extends Error {
  readonly code = "invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "DocumentInputError";
  }
}

export interface DocumentRange {
  readonly start: number;
  readonly end: number;
}

export interface DocumentLineRange {
  readonly start: number;
  readonly end: number;
}

export interface DocumentVersion {
  readonly generation: bigint;
  readonly revision: bigint;
}

export interface DocumentReadOptions {
  readonly expectedGeneration?: bigint;
  readonly expectedRevision?: bigint;
}

export interface DocumentLine {
  readonly index: number;
  readonly range: DocumentRange | null;
  readonly text: string;
}

export interface DocumentRangeWindow {
  readonly kind: "range";
  readonly generation: bigint;
  readonly revision: bigint;
  readonly range: DocumentRange;
  readonly text: string;
}

export interface DocumentLineWindow {
  readonly kind: "lines";
  readonly generation: bigint;
  readonly revision: bigint;
  readonly start: number;
  readonly end: number;
  readonly lines: readonly DocumentLine[];
  readonly totalLines: number | undefined;
}

export type DocumentRangeReader = (range: DocumentRange) => string | DocumentResult<string>;

export type DocumentLineReader = (
  range: DocumentLineRange,
) => readonly (string | DocumentLine)[] | DocumentResult<readonly (string | DocumentLine)[]>;

export type DocumentLineRangeReader = (
  line: number,
) => DocumentRange | DocumentResult<DocumentRange>;

export type DocumentNewlineCounter = (range: DocumentRange) => number | DocumentResult<number>;

export interface DocumentSourceOptions {
  readonly text?: string;
  readonly length?: number;
  readonly generation?: bigint;
  readonly revision?: bigint;
  readonly maxWindowLength?: number;
  readonly maxWindowLines?: number;
  readonly read?: DocumentRangeReader;
  readonly readRange?: DocumentRangeReader;
  readonly readLine?: (line: number) => string | DocumentResult<string>;
  readonly readLines?: DocumentLineReader;
  readonly lineRange?: DocumentLineRangeReader;
  readonly countNewlines?: DocumentNewlineCounter;
  readonly lineCount?: number;
}

export type DocumentSourceInput = DocumentSource | DocumentSourceOptions | string;

export function success<Value>(value: Value): DocumentResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: DocumentError): DocumentResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

export function documentError(
  code: DocumentErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): DocumentError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true as const,
  });
}

export function describeDocumentCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}:${cause.message.length}`;
  return typeof cause;
}

export class DocumentSource {
  readonly #text: string | undefined;
  readonly #reader: DocumentRangeReader;
  readonly #lineReader: DocumentLineReader | undefined;
  readonly #singleLineReader: ((line: number) => string | DocumentResult<string>) | undefined;
  readonly #lineRangeReader: DocumentLineRangeReader | undefined;
  readonly #newlineCounter: DocumentNewlineCounter | undefined;
  readonly #generation: bigint;
  readonly #revision: bigint;
  readonly #length: number;
  readonly #lineCount: number | undefined;
  readonly #maxWindowLength: number;
  readonly #maxWindowLines: number;

  constructor(input: string | DocumentSourceOptions) {
    const options: DocumentSourceOptions = typeof input === "string" ? { text: input } : input;
    const text = options.text;
    if (text !== undefined && typeof text !== "string") {
      throw new DocumentInputError("document source text must be a string");
    }
    const reader = options.read ?? options.readRange;
    if (text === undefined && reader === undefined) {
      throw new DocumentInputError("document source requires text or a range reader");
    }
    const length = text === undefined ? options.length : text.length;
    if (length === undefined || !isBoundedInteger(length, 0, MAX_DOCUMENT_LENGTH)) {
      throw new DocumentInputError("document source length must be a bounded non-negative integer");
    }
    const generation = options.generation ?? 0n;
    const revision = options.revision ?? 0n;
    if (!isNonNegativeBigint(generation) || !isNonNegativeBigint(revision)) {
      throw new DocumentInputError("document source generation and revision must be non-negative");
    }
    const maxWindowLength = options.maxWindowLength ?? MAX_DOCUMENT_WINDOW_LENGTH;
    const maxWindowLines = options.maxWindowLines ?? MAX_DOCUMENT_WINDOW_LINES;
    if (!isBoundedInteger(maxWindowLength, 1, MAX_DOCUMENT_WINDOW_LENGTH)) {
      throw new DocumentInputError("document source maxWindowLength is out of bounds");
    }
    if (!isBoundedInteger(maxWindowLines, 1, MAX_DOCUMENT_WINDOW_LINES)) {
      throw new DocumentInputError("document source maxWindowLines is out of bounds");
    }
    const lineCount = options.lineCount ?? (text === undefined ? undefined : countLines(text));
    if (
      lineCount !== undefined &&
      !isBoundedInteger(lineCount, text === "" ? 0 : 1, MAX_DOCUMENT_LENGTH + 1)
    ) {
      throw new DocumentInputError("document source lineCount is out of bounds");
    }

    this.#text = text;
    this.#reader = reader ?? ((range) => text?.slice(range.start, range.end) ?? "");
    this.#lineReader = options.readLines;
    this.#singleLineReader = options.readLine;
    this.#lineRangeReader = options.lineRange;
    this.#newlineCounter = options.countNewlines;
    this.#generation = generation;
    this.#revision = revision;
    this.#length = length;
    this.#lineCount = lineCount;
    this.#maxWindowLength = maxWindowLength;
    this.#maxWindowLines = maxWindowLines;
  }

  static fromString(
    text: string,
    options: Omit<DocumentSourceOptions, "text" | "length"> = {},
  ): DocumentSource {
    return new DocumentSource({ ...options, text });
  }

  get generation(): bigint {
    return this.#generation;
  }

  get revision(): bigint {
    return this.#revision;
  }

  get version(): DocumentVersion {
    return Object.freeze({ generation: this.#generation, revision: this.#revision });
  }

  get length(): number {
    return this.#length;
  }

  get lineCount(): number | undefined {
    return this.#lineCount;
  }

  get maxWindowLength(): number {
    return this.#maxWindowLength;
  }

  get maxWindowLines(): number {
    return this.#maxWindowLines;
  }

  readRange(range: DocumentRange): DocumentResult<string> {
    const checked = checkedRange(range, this.#length, this.#maxWindowLength, "source.readRange");
    if (!checked.ok) return checked;
    return this.readBounded(checked.value, "source.readRange");
  }

  read(range: DocumentRange): DocumentResult<string> {
    return this.readRange(range);
  }

  rangeWindow(range: DocumentRange): DocumentResult<DocumentRangeWindow> {
    const checked = checkedRange(range, this.#length, this.#maxWindowLength, "source.rangeWindow");
    if (!checked.ok) return checked;
    const text = this.readBounded(checked.value, "source.rangeWindow");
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

  window(range: DocumentRange): DocumentResult<DocumentRangeWindow> {
    return this.rangeWindow(range);
  }

  getRangeWindow(range: DocumentRange): DocumentResult<DocumentRangeWindow> {
    return this.rangeWindow(range);
  }

  lineWindow(range: DocumentLineRange): DocumentResult<DocumentLineWindow>;
  lineWindow(start: number, end: number): DocumentResult<DocumentLineWindow>;
  lineWindow(
    rangeOrStart: DocumentLineRange | number,
    suppliedEnd?: number,
  ): DocumentResult<DocumentLineWindow> {
    const range =
      typeof rangeOrStart === "number"
        ? { start: rangeOrStart, end: suppliedEnd ?? rangeOrStart }
        : rangeOrStart;
    const checked = checkedLineRange(
      range,
      this.#lineCount,
      this.#maxWindowLines,
      "source.lineWindow",
    );
    if (!checked.ok) return checked;
    const lines = this.readLinesBounded(checked.value);
    if (!lines.ok) return lines;
    return success(
      Object.freeze({
        kind: "lines" as const,
        generation: this.#generation,
        revision: this.#revision,
        start: checked.value.start,
        end: checked.value.end,
        lines: Object.freeze(lines.value),
        totalLines: this.#lineCount,
      }),
    );
  }

  readLineWindow(start: number, count: number): DocumentResult<DocumentLineWindow> {
    if (!isBoundedInteger(count, 0, this.#maxWindowLines)) {
      return failure(
        documentError(
          "invalid-input",
          "source.readLineWindow",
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
          "source.readLineWindow",
          ["a non-negative line start"],
          [String(start)],
          "request a non-negative line start",
        ),
      );
    }
    return this.lineWindow({ start, end: start + count });
  }

  getLineWindow(range: DocumentLineRange): DocumentResult<DocumentLineWindow> {
    return this.lineWindow(range);
  }

  countNewlines(range: DocumentRange): DocumentResult<number> {
    const checked = checkedRange(range, this.#length, MAX_DOCUMENT_LENGTH, "source.countNewlines");
    if (!checked.ok) return checked;
    if (this.#text !== undefined) {
      return success(countNewlinesInText(this.#text, checked.value));
    }
    if (this.#newlineCounter !== undefined) {
      try {
        const value = this.#newlineCounter(checked.value);
        return normalizeNumberResult(value, "source.countNewlines");
      } catch (cause: unknown) {
        return failure(sourceFailure("source.countNewlines", cause));
      }
    }
    if (checked.value.end - checked.value.start > this.#maxWindowLength) {
      return failure(
        documentError(
          "limit-exceeded",
          "source.countNewlines",
          [`a range no longer than ${this.#maxWindowLength}`],
          [String(checked.value.end - checked.value.start)],
          "provide countNewlines for large source ranges",
        ),
      );
    }
    const read = this.readBounded(checked.value, "source.countNewlines");
    if (!read.ok) return read;
    return success(countNewlinesInText(read.value, { start: 0, end: read.value.length }));
  }

  private readBounded(range: DocumentRange, operation: string): DocumentResult<string> {
    if (this.#text !== undefined) return success(this.#text.slice(range.start, range.end));
    let output = "";
    for (let start = range.start; start < range.end; start += MAX_DOCUMENT_READ_CHUNK) {
      const end = Math.min(range.end, start + MAX_DOCUMENT_READ_CHUNK);
      try {
        const value = normalizeStringResult(this.#reader({ start, end }));
        if (!value.ok) return value;
        if (value.value.length !== end - start) {
          return failure(
            documentError(
              "source-failed",
              operation,
              [`exactly ${end - start} UTF-16 code units`],
              [String(value.value.length)],
              "return the requested source range without truncation",
            ),
          );
        }
        output += value.value;
      } catch (cause: unknown) {
        return failure(sourceFailure(operation, cause));
      }
    }
    return success(output);
  }

  private readLinesBounded(range: DocumentLineRange): DocumentResult<readonly DocumentLine[]> {
    if (range.start === range.end) return success(Object.freeze([]));
    if (this.#lineReader !== undefined) {
      try {
        const result = this.#lineReader(range);
        const lines = normalizeLineReaderResult(result);
        if (!lines.ok) return lines;
        if (lines.value.length !== range.end - range.start) {
          return failure(
            documentError(
              "source-failed",
              "source.lineWindow",
              [`exactly ${range.end - range.start} lines`],
              [String(lines.value.length)],
              "return one line for every requested index",
            ),
          );
        }
        return success(
          Object.freeze(
            lines.value.map((line, offset) =>
              Object.freeze(normalizeLine(line, range.start + offset)),
            ),
          ),
        );
      } catch (cause: unknown) {
        return failure(sourceFailure("source.lineWindow", cause));
      }
    }
    if (this.#singleLineReader !== undefined) {
      const lines: DocumentLine[] = [];
      for (let index = range.start; index < range.end; index += 1) {
        try {
          const line = normalizeStringResult(this.#singleLineReader(index));
          if (!line.ok) return line;
          lines.push(Object.freeze({ index, range: null, text: line.value }));
        } catch (cause: unknown) {
          return failure(sourceFailure("source.lineWindow", cause));
        }
      }
      return success(Object.freeze(lines));
    }
    if (this.#text !== undefined) return success(Object.freeze(stringLines(this.#text, range)));
    if (this.#lineRangeReader !== undefined) {
      const lines: DocumentLine[] = [];
      for (let index = range.start; index < range.end; index += 1) {
        try {
          const sourceRange = normalizeRangeResult(this.#lineRangeReader(index));
          if (!sourceRange.ok) return sourceRange;
          const checked = checkedRange(
            sourceRange.value,
            this.#length,
            this.#maxWindowLength,
            "source.lineWindow",
          );
          if (!checked.ok) return checked;
          const text = this.readBounded(checked.value, "source.lineWindow");
          if (!text.ok) return text;
          lines.push(
            Object.freeze({ index, range: Object.freeze(checked.value), text: text.value }),
          );
        } catch (cause: unknown) {
          return failure(sourceFailure("source.lineWindow", cause));
        }
      }
      return success(Object.freeze(lines));
    }
    return failure(
      documentError(
        "unsupported",
        "source.lineWindow",
        ["readLines, readLine, lineRange, or text"],
        ["no line reader"],
        "provide a bounded line reader for virtual line windows",
      ),
    );
  }
}

function normalizeStringResult(value: string | DocumentResult<string>): DocumentResult<string> {
  if (typeof value === "string") return success(value);
  if (value.ok) return success(value.value);
  return failure(value.error);
}

function normalizeNumberResult(
  value: number | DocumentResult<number>,
  operation: string,
): DocumentResult<number> {
  if (typeof value === "number") {
    if (isBoundedInteger(value, 0, MAX_DOCUMENT_LENGTH + 1)) return success(value);
    return failure(
      documentError(
        "source-failed",
        operation,
        ["a bounded non-negative newline count"],
        [String(value)],
        "return a bounded non-negative newline count",
      ),
    );
  }
  if (value.ok) {
    if (isBoundedInteger(value.value, 0, MAX_DOCUMENT_LENGTH + 1)) return success(value.value);
    return failure(
      documentError(
        "source-failed",
        operation,
        ["a bounded non-negative newline count"],
        [String(value.value)],
        "return a bounded non-negative newline count",
      ),
    );
  }
  return failure(value.error);
}

function normalizeLineReaderResult(
  value: readonly (string | DocumentLine)[] | DocumentResult<readonly (string | DocumentLine)[]>,
): DocumentResult<readonly (string | DocumentLine)[]> {
  if (Array.isArray(value)) return success(value);
  if ("ok" in value && value.ok) return success(value.value);
  if ("ok" in value) return failure(value.error);
  return failure(
    documentError(
      "source-failed",
      "source.lineWindow",
      ["a line reader result"],
      ["invalid line reader result"],
      "return an array of lines or a typed source result",
    ),
  );
}

function normalizeRangeResult(
  value: DocumentRange | DocumentResult<DocumentRange>,
): DocumentResult<DocumentRange> {
  if (value !== null && typeof value === "object" && "start" in value && "end" in value)
    return success(value);
  if (value === null || typeof value !== "object") {
    return failure(
      documentError(
        "source-failed",
        "source.lineWindow",
        ["a document range"],
        ["invalid range reader result"],
        "return a bounded source range",
      ),
    );
  }
  if (value.ok) return success(value.value);
  return failure(value.error);
}

function normalizeLine(line: string | DocumentLine, index: number): DocumentLine {
  if (typeof line === "string") return { index, range: null, text: line };
  return { index, range: line.range, text: line.text };
}

function stringLines(text: string, range: DocumentLineRange): DocumentLine[] {
  const lines: DocumentLine[] = [];
  let lineIndex = 0;
  let start = 0;
  for (let cursor = 0; cursor <= text.length; cursor += 1) {
    const atEnd = cursor === text.length;
    if (!atEnd && text.charCodeAt(cursor) !== 10) continue;
    if (lineIndex >= range.start && lineIndex < range.end) {
      const contentEnd = cursor > start && text.charCodeAt(cursor - 1) === 13 ? cursor - 1 : cursor;
      lines.push({
        index: lineIndex,
        range: { start, end: contentEnd },
        text: text.slice(start, contentEnd),
      });
    }
    lineIndex += 1;
    start = cursor + 1;
    if (lineIndex >= range.end) break;
  }
  return lines;
}

function countLines(text: string): number {
  return text === "" ? 0 : countNewlinesInText(text, { start: 0, end: text.length }) + 1;
}

function countNewlinesInText(text: string, range: DocumentRange): number {
  let count = 0;
  for (let index = range.start; index < range.end; index += 1) {
    if (text.charCodeAt(index) === 10) count += 1;
  }
  return count;
}

function checkedRange(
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
        [`${String(value.start)}..${String(value.end)}`],
        "use integer UTF-16 offsets within the source",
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
        "request a smaller virtual window",
      ),
    );
  }
  return success({ start: value.start, end: value.end });
}

function checkedLineRange(
  value: DocumentLineRange,
  lineCount: number | undefined,
  maximum: number,
  operation: string,
): DocumentResult<DocumentLineRange> {
  const upper = lineCount === undefined ? MAX_DOCUMENT_LENGTH + 1 : lineCount;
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
        [`${String(value.start)}..${String(value.end)}`],
        "use integer line indexes within the source",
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

function sourceFailure(operation: string, cause: unknown): DocumentError {
  return documentError(
    "source-failed",
    operation,
    ["a readable bounded source"],
    [describeDocumentCause(cause)],
    "repair the source reader and retry the operation",
  );
}

function isBoundedInteger(value: number, minimum: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isNonNegativeBigint(value: bigint): boolean {
  return value >= 0n;
}
