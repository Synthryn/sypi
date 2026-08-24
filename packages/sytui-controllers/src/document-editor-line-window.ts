import {
  MAX_DOCUMENT_WINDOW_LENGTH,
  MAX_DOCUMENT_WINDOW_LINES,
  documentError,
  failure,
  success,
  type DocumentLineRange,
  type DocumentLineWindow,
  type DocumentResult,
  type DocumentSource,
} from "./document-source.ts";
import {
  countNewlines,
  mapLineRangeToSource,
  splitWindowLines,
  type DocumentLineEdit,
  type DocumentPiece,
} from "./document-editor-helpers.ts";
import { readDocumentLineMapWindow, type DocumentLineMapSegment } from "./document-editor-lines.ts";

type DocumentLineHistory = readonly (readonly DocumentLineEdit[] | null)[];

export function readEditedLineWindow(options: {
  readonly lineMap: readonly DocumentLineMapSegment[] | null;
  readonly lineHistory: DocumentLineHistory;
  readonly lineHistoryIncomplete: boolean;
  readonly source: DocumentSource;
  readonly pieces: readonly DocumentPiece[];
  readonly range: DocumentLineRange;
  readonly generation: bigint;
  readonly revision: bigint;
  readonly lineCount: number | undefined;
  readonly length: number;
  readonly readRange: (range: {
    readonly start: number;
    readonly end: number;
  }) => DocumentResult<string>;
}): DocumentResult<DocumentLineWindow> {
  const mappedByCheckpoint = readDocumentLineMapWindow(
    options.lineMap,
    options.range,
    options.source,
    options.generation,
    options.revision,
    options.lineCount,
  );
  if (mappedByCheckpoint !== undefined) return mappedByCheckpoint;
  const mapped =
    options.lineMap === null && !options.lineHistoryIncomplete
      ? mapLineRangeToSource(options.range, options.lineHistory)
      : undefined;
  if (mapped !== undefined) {
    const source = options.source.lineWindow(mapped);
    if (source.ok) {
      return success(
        Object.freeze({
          ...source.value,
          generation: options.generation,
          revision: options.revision,
          start: options.range.start,
          end: options.range.end,
          lines: Object.freeze(
            source.value.lines.map((line, index) =>
              Object.freeze({ ...line, index: options.range.start + index, range: null }),
            ),
          ),
          totalLines: options.lineCount,
        }),
      );
    }
  }
  const sourceBackedWindow =
    options.source.lineCount !== undefined &&
    (options.source.maxWindowLength < MAX_DOCUMENT_WINDOW_LENGTH ||
      options.length > MAX_DOCUMENT_WINDOW_LENGTH);
  if (sourceBackedWindow) {
    const sourceLines = readEditedLinesFromSource(
      options.source,
      options.pieces,
      options.range,
      options.generation,
      options.revision,
      options.lineCount,
    );
    if (sourceLines !== undefined) return sourceLines;
  }
  const scanLimit = Math.min(options.length, MAX_DOCUMENT_WINDOW_LENGTH);
  const read = options.readRange({ start: 0, end: scanLimit });
  if (read.ok) {
    const lines = splitWindowLines(read.value, options.range, scanLimit === options.length);
    if (lines.ok) {
      return success(
        Object.freeze({
          kind: "lines" as const,
          generation: options.generation,
          revision: options.revision,
          start: options.range.start,
          end: options.range.end,
          lines: Object.freeze(lines.value),
          totalLines: options.lineCount,
        }),
      );
    }
    return lines;
  }
  return read;
}

export function readEditedLinesFromSource(
  source: DocumentSource,
  pieces: readonly DocumentPiece[],
  range: DocumentLineRange,
  generation: bigint,
  revision: bigint,
  totalLines: number | undefined,
): DocumentResult<DocumentLineWindow> | undefined {
  if (range.start > MAX_DOCUMENT_WINDOW_LINES || range.start === range.end || totalLines === 0) {
    return range.start > MAX_DOCUMENT_WINDOW_LINES ? lineWindowLimitFailure() : undefined;
  }
  const first = source.lineWindow({ start: 0, end: 1 });
  if (!first.ok || first.value.lines.length !== 1) return undefined;
  const firstLine = first.value.lines[0];
  if (firstLine === undefined) return undefined;

  let output = "";
  let sourceLineIndex = 0;
  let sourceLineStart = firstLine.range?.start ?? 0;
  let sourceLine = firstLine;
  let newlineCount = 0;
  const maximumSourceLines = Math.max(
    MAX_DOCUMENT_WINDOW_LINES,
    range.end + MAX_DOCUMENT_WINDOW_LINES,
  );

  const result = (): DocumentResult<DocumentLineWindow> | undefined => {
    if (output.length > MAX_DOCUMENT_WINDOW_LENGTH) return lineWindowLimitFailure();
    const lines = splitWindowLines(output, range, true);
    if (!lines.ok || lines.value.length !== range.end - range.start) return undefined;
    return success(
      Object.freeze({
        kind: "lines" as const,
        generation,
        revision,
        start: range.start,
        end: range.end,
        lines: Object.freeze(lines.value.map((line) => Object.freeze({ ...line, range: null }))),
        totalLines,
      }),
    );
  };

  const complete = (): DocumentResult<DocumentLineWindow> | undefined =>
    newlineCount >= range.end ? result() : undefined;

  const append = (text: string): DocumentResult<DocumentLineWindow> | undefined => {
    output += text;
    newlineCount += countNewlines(text);
    return complete();
  };

  const nextSourceLine = (): boolean => {
    sourceLineIndex += 1;
    if (sourceLineIndex >= maximumSourceLines) return false;
    if (source.lineCount !== undefined && sourceLineIndex >= source.lineCount) return false;
    const next = source.lineWindow({ start: sourceLineIndex, end: sourceLineIndex + 1 });
    if (!next.ok) return false;
    const line = next.value.lines[0];
    if (line === undefined) return false;
    const inferredStart = sourceLineStart + sourceLine.text.length + 1;
    sourceLineStart = line.range?.start ?? inferredStart;
    sourceLine = line;
    return true;
  };

  for (const piece of pieces) {
    if (piece.kind === "inserted") {
      const done = append(piece.text);
      if (done !== undefined) return done;
      continue;
    }
    let cursor = piece.start;
    while (cursor < piece.end) {
      const sourceLineEnd = sourceLine.range?.end ?? sourceLineStart + sourceLine.text.length;
      if (cursor > sourceLineEnd) {
        // A source piece can begin far beyond the bounded scan. Returning the
        // partial accumulator here is unsafe: an empty accumulator is parsed
        // as the document's first empty line by splitWindowLines. Keep the
        // failure typed so callers never observe a fabricated line window.
        if (!nextSourceLine()) return lineWindowLimitFailure();
        continue;
      }
      if (cursor === sourceLineEnd) {
        if (piece.end <= sourceLineEnd) break;
        const done = append("\n");
        if (done !== undefined) return done;
        if (!nextSourceLine()) return lineWindowLimitFailure();
        cursor = Math.max(cursor, sourceLineStart);
        continue;
      }
      const end = Math.min(piece.end, sourceLineEnd);
      const done = append(sourceLine.text.slice(cursor - sourceLineStart, end - sourceLineStart));
      if (done !== undefined) return done;
      cursor = end;
      if (cursor < piece.end) {
        const newline = append("\n");
        if (newline !== undefined) return newline;
        if (!nextSourceLine()) return lineWindowLimitFailure();
        cursor = Math.max(cursor, sourceLineStart);
      }
    }
  }
  return result();
}

function lineWindowLimitFailure(): DocumentResult<DocumentLineWindow> {
  return failure(
    documentError(
      "limit-exceeded",
      "editor.lineWindow",
      ["a line window within the bounded source scan"],
      ["the requested line range"],
      "provide a source line map or request a shallower line window",
    ),
  );
}
