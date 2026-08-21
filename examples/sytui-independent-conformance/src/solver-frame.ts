import {
  asArray,
  asObject,
  booleanValue,
  numberValue,
  required,
  stringValue,
  type JsonObject,
  type JsonValue,
} from "./json.js";
import { HASH, asEnvelope, decimalId, errorMessage, uniqueIds } from "./solver-utils.js";
import type { VectorResult } from "./solver-types.js";

export function solveCellFrameCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "CellFrame fixture", "cell-frames");
  return asArray(required(root, "frames", "CellFrame fixture"), "CellFrame frames").map(
    (entry, index) => {
      const vector = asObject(entry, `CellFrame vector ${index}`);
      const id = stringValue(
        required(vector, "id", `CellFrame vector ${index}`),
        "CellFrame vector id",
      );
      try {
        const frame = asObject(
          required(vector, "frame", `CellFrame vector ${id}`),
          `CellFrame ${id}`,
        );
        const output = validateCellFrame(frame);
        const expected = asObject(
          required(vector, "expected", `CellFrame vector ${id}`),
          `CellFrame expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `CellFrame expected ${id}`),
          "CellFrame expected status",
        );
        const status: VectorResult["status"] =
          output.status === expectedStatus ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : "CellFrame outcome differs",
          output,
        };
      } catch (cause: unknown) {
        const expected = asObject(
          required(vector, "expected", `CellFrame vector ${id}`),
          `CellFrame expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `CellFrame expected ${id}`),
          "CellFrame expected status",
        );
        const reason = errorMessage(cause);
        const status: VectorResult["status"] = expectedStatus === "refused" ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : reason,
          output: { status: "refused", reason },
        };
      }
    },
  );
}

function validateCellFrame(frame: JsonObject): JsonObject {
  const spec = asObject(required(frame, "spec", "CellFrame"), "CellFrame spec");
  validateCellFrameSpec(spec);
  const columns = numberValue(required(frame, "columns", "CellFrame"), "CellFrame columns");
  const rows = numberValue(required(frame, "rows", "CellFrame"), "CellFrame rows");
  validateCellFrameIdentity(frame);
  const cells = asArray(required(frame, "cells", "CellFrame"), "CellFrame cells");
  if (cells.length !== columns * rows) throw new Error("SYTUI_CELLFRAME_CELL_COUNT");
  const styles = asArray(required(frame, "styles", "CellFrame"), "CellFrame styles");
  const links = asArray(required(frame, "links", "CellFrame"), "CellFrame links");
  const spans = asArray(required(frame, "spans", "CellFrame"), "CellFrame spans");
  const styleIds = uniqueIds(styles, "CellFrame style");
  if (!styleIds.has("0")) throw new Error("SYTUI_CELLFRAME_DEFAULT_STYLE_MISSING");
  const linkIds = uniqueIds(links, "CellFrame link");
  const spansResult = validateCellFrameSpans(spans, cells, columns, rows, styleIds, linkIds);
  validateCellFrameCells(cells, spansResult.spanIds, linkIds);
  validateCellFrameCursor(frame, columns, rows);
  validateCellFrameHashes(frame);
  return {
    status: "accepted",
    columns,
    rows,
    spanCount: spans.length,
    occupiedCells: spansResult.occupiedCells,
  };
}

function validateCellFrameSpec(spec: JsonObject): void {
  if (
    stringValue(required(spec, "contractId", "CellFrame spec"), "CellFrame contract") !==
    "CellFrame"
  ) {
    throw new Error("SYTUI_CELLFRAME_CONTRACT_UNSUPPORTED");
  }
  if (stringValue(required(spec, "revision", "CellFrame spec"), "CellFrame revision") !== "0.2") {
    throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  }
}

function validateCellFrameIdentity(frame: JsonObject): void {
  decimalId(required(frame, "frameId", "CellFrame"), "CellFrame frame ID");
  decimalId(required(frame, "sceneRevision", "CellFrame"), "CellFrame scene revision");
}

interface CellFrameSpansResult {
  readonly spanIds: ReadonlySet<string>;
  readonly occupiedCells: number;
}

function validateCellFrameSpans(
  spans: readonly JsonValue[],
  cells: readonly JsonValue[],
  columns: number,
  rows: number,
  styleIds: ReadonlySet<string>,
  linkIds: ReadonlySet<string>,
): CellFrameSpansResult {
  const spanIds = new Set<string>();
  const occupied = new Set<number>();
  for (const [index, entry] of spans.entries()) {
    validateCellFrameSpan(entry, index, cells, columns, rows, styleIds, linkIds, spanIds, occupied);
  }
  return { spanIds, occupiedCells: occupied.size };
}

function validateCellFrameSpan(
  entry: JsonValue,
  index: number,
  cells: readonly JsonValue[],
  columns: number,
  rows: number,
  styleIds: ReadonlySet<string>,
  linkIds: ReadonlySet<string>,
  spanIds: Set<string>,
  occupied: Set<number>,
): void {
  const span = asObject(entry, `CellFrame span ${index}`);
  const spanId = decimalId(required(span, "id", `CellFrame span ${index}`), "CellFrame span ID");
  if (spanIds.has(spanId)) throw new Error("SYTUI_CELLFRAME_DUPLICATE_SPAN");
  spanIds.add(spanId);
  const row = numberValue(required(span, "row", `CellFrame span ${index}`), "CellFrame span row");
  const start = numberValue(
    required(span, "startColumn", `CellFrame span ${index}`),
    "CellFrame span start",
  );
  const width = numberValue(
    required(span, "width", `CellFrame span ${index}`),
    "CellFrame span width",
  );
  if (width < 1 || row >= rows || start >= columns || width > columns - start) {
    throw new Error("SYTUI_CELLFRAME_SPAN_BOUNDS");
  }
  const styleId = decimalId(
    required(span, "styleId", `CellFrame span ${index}`),
    "CellFrame span style",
  );
  if (!styleIds.has(styleId)) throw new Error("SYTUI_CELLFRAME_STYLE_MISSING");
  const linkId = required(span, "linkId", `CellFrame span ${index}`);
  if (linkId !== null && !linkIds.has(decimalId(linkId, "CellFrame span link"))) {
    throw new Error("SYTUI_CELLFRAME_LINK_MISSING");
  }
  validateCellFrameSpanCells(spanId, row, start, width, columns, cells, occupied);
}

function validateCellFrameSpanCells(
  spanId: string,
  row: number,
  start: number,
  width: number,
  columns: number,
  cells: readonly JsonValue[],
  occupied: Set<number>,
): void {
  for (let offset = 0; offset < width; offset += 1) {
    const cellIndex = row * columns + start + offset;
    if (occupied.has(cellIndex)) throw new Error("SYTUI_CELLFRAME_SPAN_OVERLAP");
    occupied.add(cellIndex);
    const cell = asObject(cells[cellIndex] ?? {}, `CellFrame cell ${cellIndex}`);
    validateCellFrameSpanCell(cell, cellIndex, spanId, offset);
  }
}

function validateCellFrameSpanCell(
  cell: JsonObject,
  cellIndex: number,
  spanId: string,
  offset: number,
): void {
  const kind = stringValue(
    required(cell, "kind", `CellFrame cell ${cellIndex}`),
    "CellFrame cell kind",
  );
  if (offset === 0 && kind !== "head") throw new Error("SYTUI_CELLFRAME_HEAD_MISSING");
  if (offset > 0 && kind !== "continuation")
    throw new Error("SYTUI_CELLFRAME_CONTINUATION_MISSING");
  const cellSpanId = decimalId(
    required(cell, "spanId", `CellFrame cell ${cellIndex}`),
    "CellFrame cell span",
  );
  if (cellSpanId !== spanId) throw new Error("SYTUI_CELLFRAME_SPAN_REFERENCE");
  if (
    offset > 0 &&
    numberValue(
      required(cell, "headOffset", `CellFrame cell ${cellIndex}`),
      "CellFrame head offset",
    ) !== offset
  ) {
    throw new Error("SYTUI_CELLFRAME_HEAD_OFFSET");
  }
}

function validateCellFrameCells(
  cells: readonly JsonValue[],
  spanIds: ReadonlySet<string>,
  linkIds: ReadonlySet<string>,
): void {
  for (const [index, entry] of cells.entries()) {
    validateCellFrameCell(entry, index, spanIds, linkIds);
  }
}

function validateCellFrameCell(
  entry: JsonValue,
  index: number,
  spanIds: ReadonlySet<string>,
  linkIds: ReadonlySet<string>,
): void {
  const cell = asObject(entry, `CellFrame cell ${index}`);
  const kind = stringValue(
    required(cell, "kind", `CellFrame cell ${index}`),
    "CellFrame cell kind",
  );
  if (kind === "empty") {
    decimalId(required(cell, "styleId", `CellFrame empty cell ${index}`), "CellFrame empty style");
    const linkId = required(cell, "linkId", `CellFrame empty cell ${index}`);
    if (linkId !== null && !linkIds.has(decimalId(linkId, "CellFrame empty link"))) {
      throw new Error("SYTUI_CELLFRAME_LINK_MISSING");
    }
  } else if (kind === "head" || kind === "continuation") {
    validateCellFrameReference(cell, index, kind, spanIds);
  } else {
    throw new Error("SYTUI_CELLFRAME_CELL_KIND");
  }
}

function validateCellFrameReference(
  cell: JsonObject,
  index: number,
  kind: string,
  spanIds: ReadonlySet<string>,
): void {
  const spanId = decimalId(
    required(cell, "spanId", `CellFrame cell ${index}`),
    "CellFrame cell span",
  );
  if (!spanIds.has(spanId)) throw new Error("SYTUI_CELLFRAME_SPAN_REFERENCE");
  if (kind === "continuation") {
    const headOffset = numberValue(
      required(cell, "headOffset", `CellFrame cell ${index}`),
      "CellFrame head offset",
    );
    if (headOffset < 1) throw new Error("SYTUI_CELLFRAME_HEAD_OFFSET");
  }
}

function validateCellFrameCursor(frame: JsonObject, columns: number, rows: number): void {
  const cursor = required(frame, "cursor", "CellFrame");
  if (cursor === null) return;
  const cursorObject = asObject(cursor, "CellFrame cursor");
  const column = numberValue(required(cursorObject, "column", "CellFrame cursor"), "cursor column");
  const row = numberValue(required(cursorObject, "row", "CellFrame cursor"), "cursor row");
  if (column >= columns || row >= rows) throw new Error("SYTUI_CELLFRAME_CURSOR_BOUNDS");
  booleanValue(required(cursorObject, "visible", "CellFrame cursor"), "cursor visibility");
}

function validateCellFrameHashes(frame: JsonObject): void {
  const unicodeHash = stringValue(
    required(frame, "unicodeProfileHash", "CellFrame"),
    "Unicode profile hash",
  );
  const themeHash = stringValue(
    required(frame, "themeProfileHash", "CellFrame"),
    "Theme profile hash",
  );
  if (!HASH.test(unicodeHash) || !HASH.test(themeHash))
    throw new Error("SYTUI_CELLFRAME_PROFILE_HASH");
  const frameHash = stringValue(required(frame, "frameHash", "CellFrame"), "CellFrame hash");
  if (!HASH.test(frameHash)) throw new Error("SYTUI_CELLFRAME_HASH");
}
