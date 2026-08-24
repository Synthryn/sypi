import {
  contractErrorContext,
  contractFailure,
  type ContractResult,
  sha256Text,
  validateContractValue,
  type CellFrame,
  type CellLinkRecord,
  type CellStyleRecord,
  type FrameCell,
  type OwnerSpan,
} from "@sytui/spec";

import type { UnicodeSpan } from "./unicode.ts";
import {
  MAX_HYPERLINK_ENTRIES,
  MAX_HYPERLINK_METADATA_BYTES,
  MAX_HYPERLINK_URI_LENGTH,
} from "./link-policy.ts";

const MAX_DIMENSION = 32_768;
const MAX_FRAME_CELLS = 1_000_000;
const MAX_TEXT = 1_000_000;
const MAX_FRAME_TEXT_BYTES = 4_194_304;
const MAX_TABLE_ENTRIES = 65_536;
const MAX_ID_LENGTH = 128;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;
const TEXT_ENCODER = new TextEncoder();

export type FrameAttribute = (typeof STYLE_ATTRIBUTES)[number];

export interface CellFrameStyleInput {
  readonly id?: string;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly FrameAttribute[];
}

export interface CellFrameLinkInput {
  readonly id?: string;
  readonly uri: string;
}

export interface CellFrameSpanInput {
  readonly id: string;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly styleId?: string;
  readonly linkId?: string | null;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
  readonly sourceStart?: number | null;
  readonly sourceEnd?: number | null;
}

export interface CellFrameCursorInput {
  readonly column: number;
  readonly row: number;
  readonly visible: boolean;
  readonly shape: "bar" | "block" | "underline";
}

export interface CellFrameInput {
  readonly frameId: string | bigint;
  readonly sceneRevision: string | bigint;
  readonly columns: number;
  readonly rows: number;
  readonly unicodeProfileHash: string;
  readonly themeProfileHash: string;
  readonly cursor?: CellFrameCursorInput | null;
  readonly styles?: readonly CellFrameStyleInput[];
  readonly links?: readonly CellFrameLinkInput[];
  readonly spans: readonly CellFrameSpanInput[];
}

export interface FrameCellLocation {
  readonly row: number;
  readonly column: number;
}

export interface FrameCellResolution {
  readonly location: FrameCellLocation;
  readonly cell: FrameCell;
}

export interface FrameContinuationResolution extends FrameCellResolution {
  readonly head: FrameCellResolution;
}

type FrameFailureCode =
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER";

class FrameInputError extends Error {
  readonly code: FrameFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: FrameFailureCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "FrameInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

const DEFAULT_STYLE: Readonly<CellStyleRecord> = Object.freeze({
  id: "0",
  foreground: "default",
  background: "default",
  attributes: Object.freeze([]),
});

export function composeCellFrame(input: CellFrameInput): ContractResult<CellFrame> {
  try {
    const normalized = normalizeInput(snapshotCellFrameInput(input));
    const payload = composePayload(normalized);
    const frameHash = sha256Text(JSON.stringify(payload));
    const frame = Object.freeze({ ...payload, frameHash });
    const validated = validateContractValue("CellFrame", frame);
    if (!validated.ok) return validated;
    return Object.freeze({ ok: true, value: frame });
  } catch (cause: unknown) {
    return frameFailure(cause);
  }
}

/**
 * Capture the complete caller-owned input before validation starts. A frame
 * must be derived from one coherent transaction even when an adapter reuses
 * or updates its input objects while the synchronous composition runs.
 */
function snapshotCellFrameInput(input: CellFrameInput): CellFrameInput {
  const cursor = input.cursor;
  return Object.freeze({
    cursor:
      cursor === undefined || cursor === null
        ? cursor
        : Object.freeze({
            column: cursor.column,
            row: cursor.row,
            shape: cursor.shape,
            visible: cursor.visible,
          }),
    columns: input.columns,
    frameId: input.frameId,
    links: snapshotLinks(input.links),
    rows: input.rows,
    sceneRevision: input.sceneRevision,
    spans: snapshotSpans(input.spans),
    styles: snapshotStyles(input.styles),
    themeProfileHash: input.themeProfileHash,
    unicodeProfileHash: input.unicodeProfileHash,
  });
}

function snapshotStyles(
  styles: readonly CellFrameStyleInput[] | undefined,
): readonly CellFrameStyleInput[] | undefined {
  if (styles === undefined) return undefined;
  if (styles.length > MAX_TABLE_ENTRIES) limit("style records", styles.length);
  return Object.freeze(
    styles.map((style) =>
      Object.freeze({
        attributes: Object.freeze([...style.attributes]),
        background: style.background,
        foreground: style.foreground,
        id: style.id,
      }),
    ),
  );
}

function snapshotLinks(
  links: readonly CellFrameLinkInput[] | undefined,
): readonly CellFrameLinkInput[] | undefined {
  if (links === undefined) return undefined;
  if (links.length > MAX_TABLE_ENTRIES) limit("link records", links.length);
  return Object.freeze(links.map((link) => Object.freeze({ id: link.id, uri: link.uri })));
}

function snapshotSpans(spans: readonly CellFrameSpanInput[]): readonly CellFrameSpanInput[] {
  if (spans.length > MAX_FRAME_CELLS) limit("frame spans", spans.length);
  return Object.freeze(
    spans.map((span) =>
      Object.freeze({
        hitOwner: span.hitOwner,
        id: span.id,
        linkId: span.linkId,
        row: span.row,
        semanticOwner: span.semanticOwner,
        sourceEnd: span.sourceEnd,
        sourceStart: span.sourceStart,
        startColumn: span.startColumn,
        styleId: span.styleId,
        text: span.text,
        width: span.width,
      }),
    ),
  );
}

export function frameFromUnicode(
  input: Omit<CellFrameInput, "spans"> & Readonly<{ spans: readonly UnicodeSpan[] }>,
): ContractResult<CellFrame> {
  return composeCellFrame(input);
}

export function resolveFrameCell(
  frame: CellFrame,
  row: number,
  column: number,
): FrameCellResolution | null {
  if (!isCellCoordinate(frame, row, column)) return null;
  const cell = frame.cells[row * frame.columns + column];
  if (cell === undefined) return null;
  return Object.freeze({ location: Object.freeze({ row, column }), cell });
}

export function resolveContinuationHead(
  frame: CellFrame,
  row: number,
  column: number,
): FrameContinuationResolution | null {
  const resolved = resolveFrameCell(frame, row, column);
  if (resolved === null || resolved.cell.kind !== "continuation") return null;
  const headColumn = column - resolved.cell.headOffset;
  const head = resolveFrameCell(frame, row, headColumn);
  if (head === null || head.cell.kind !== "head" || head.cell.spanId !== resolved.cell.spanId) {
    return null;
  }
  return Object.freeze({ ...resolved, head });
}

function normalizeInput(input: CellFrameInput): NormalizedFrameInput {
  validateDimension(input.columns, "columns");
  validateDimension(input.rows, "rows");
  const cellCount = input.columns * input.rows;
  if (cellCount > MAX_FRAME_CELLS) {
    limit("frame cells", cellCount);
  }
  const frameId = normalizeUint64(input.frameId, "frame ID");
  const sceneRevision = normalizeUint64(input.sceneRevision, "scene revision");
  validateHash(input.unicodeProfileHash, "Unicode profile hash");
  validateHash(input.themeProfileHash, "theme profile hash");
  const styles = normalizeStyles(input.styles ?? []);
  const links = normalizeLinks(input.links ?? []);
  const spans = normalizeSpans(input.spans, input.columns, input.rows, styles, links);
  const cursor = normalizeCursor(input.cursor ?? null, input.columns, input.rows);
  return Object.freeze({
    frameId,
    sceneRevision,
    columns: input.columns,
    rows: input.rows,
    unicodeProfileHash: input.unicodeProfileHash,
    themeProfileHash: input.themeProfileHash,
    cursor,
    styles,
    links,
    spans,
  });
}

interface NormalizedFrameInput {
  readonly frameId: string;
  readonly sceneRevision: string;
  readonly columns: number;
  readonly rows: number;
  readonly unicodeProfileHash: string;
  readonly themeProfileHash: string;
  readonly cursor: CellFrameCursorInput | null;
  readonly styles: NormalizedStyleTable;
  readonly links: NormalizedLinkTable;
  readonly spans: readonly NormalizedSpan[];
}

interface NormalizedStyleTable {
  readonly records: readonly CellStyleRecord[];
  readonly ids: ReadonlyMap<string, string>;
}

interface NormalizedLinkTable {
  readonly records: readonly CellLinkRecord[];
  readonly ids: ReadonlyMap<string, string>;
}

interface NormalizedSpan {
  readonly inputId: string;
  readonly id: string;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: string;
  readonly linkId: string | null;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
}

function composePayload(input: NormalizedFrameInput): Omit<CellFrame, "frameHash"> {
  const cells: FrameCell[] = Array.from({ length: input.columns * input.rows }, () =>
    Object.freeze({ kind: "empty" as const, styleId: "0", linkId: null }),
  );
  const spans: OwnerSpan[] = [];
  const spanIds = new Map<string, string>();
  const ownerIds = new Map<string, string>([["0", "0"]]);
  let nextOwnerId = 1;

  for (let index = 0; index < input.spans.length; index += 1) {
    const span = input.spans[index];
    if (span === undefined) continue;
    const spanId = String(spans.length);
    spanIds.set(span.inputId, spanId);
    const semanticOwner = internOwner(span.semanticOwner, ownerIds, () => {
      const value = String(nextOwnerId);
      nextOwnerId += 1;
      return value;
    });
    const hitOwner =
      span.hitOwner === null
        ? null
        : internOwner(span.hitOwner, ownerIds, () => {
            const value = String(nextOwnerId);
            nextOwnerId += 1;
            return value;
          });
    spans.push(
      Object.freeze({
        id: spanId,
        row: span.row,
        startColumn: span.startColumn,
        width: span.width,
        text: span.text,
        styleId: span.styleId,
        linkId: span.linkId,
        semanticOwner,
        hitOwner,
        sourceStart: span.sourceStart,
        sourceEnd: span.sourceEnd,
      }),
    );
  }

  for (let index = 0; index < input.spans.length; index += 1) {
    const span = input.spans[index];
    if (span === undefined) continue;
    const spanId = spanIds.get(span.inputId);
    if (spanId === undefined) throw new Error("normalized span ID is missing");
    for (let offset = 0; offset < span.width; offset += 1) {
      const cellIndex = span.row * input.columns + span.startColumn + offset;
      if (cells[cellIndex]?.kind !== "empty") {
        invalid("non-overlapping spans", `span ${index} overlaps an occupied cell`);
      }
      cells[cellIndex] =
        offset === 0
          ? Object.freeze({ kind: "head" as const, spanId })
          : Object.freeze({ kind: "continuation" as const, spanId, headOffset: offset });
    }
  }

  return Object.freeze({
    spec: Object.freeze({ contractId: "CellFrame" as const, revision: "0.2" as const }),
    frameId: input.frameId,
    sceneRevision: input.sceneRevision,
    columns: input.columns,
    rows: input.rows,
    unicodeProfileHash: input.unicodeProfileHash,
    themeProfileHash: input.themeProfileHash,
    cursor: input.cursor === null ? null : Object.freeze({ ...input.cursor }),
    styles: input.styles.records,
    links: input.links.records,
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
  });
}

function normalizeStyles(styles: readonly CellFrameStyleInput[]): NormalizedStyleTable {
  const count = styles.length;
  if (!Number.isSafeInteger(count) || count < 0) {
    malformed("a bounded style table", "<invalid>", "repair the frame styles and retry");
  }
  if (count > MAX_TABLE_ENTRIES) limit("style records", count);
  const records: CellStyleRecord[] = [DEFAULT_STYLE];
  const ids = new Map<string, string>([
    ["0", "0"],
    ["default", "0"],
  ]);
  for (let index = 0; index < count; index += 1) {
    const style = styles[index];
    if (style === undefined) {
      malformed("a complete style record", "<missing>", "repair the frame styles and retry");
    }
    const sourceId = style.id ?? `style-${index}`;
    if (ids.has(sourceId)) invalid("unique style IDs", sourceId);
    validateColorReference(style.foreground, "style foreground");
    validateColorReference(style.background, "style background");
    const attributes = normalizeAttributes(style.attributes);
    const id = String(records.length);
    ids.set(sourceId, id);
    records.push(
      Object.freeze({
        id,
        foreground: style.foreground,
        background: style.background,
        attributes,
      }),
    );
  }
  return Object.freeze({ records: Object.freeze(records), ids });
}

function normalizeLinks(links: readonly CellFrameLinkInput[]): NormalizedLinkTable {
  const count = links.length;
  if (!Number.isSafeInteger(count) || count < 0) {
    malformed("a bounded link table", "<invalid>", "repair the frame links and retry");
  }
  if (count > MAX_HYPERLINK_ENTRIES) limit("link records", count);
  const records: CellLinkRecord[] = [];
  const ids = new Map<string, string>();
  let metadataBytes = 0;
  for (let index = 0; index < count; index += 1) {
    const link = links[index];
    if (link === undefined) {
      malformed("a complete link record", "<missing>", "repair the frame links and retry");
    }
    const sourceId = link.id ?? `link-${index}`;
    if (ids.has(sourceId)) invalid("unique link IDs", sourceId);
    if (link.uri.length < 1) {
      invalid("a non-empty link URI", link.uri);
    }
    if (link.uri.length > MAX_HYPERLINK_URI_LENGTH) {
      limit("link URI", link.uri.length);
    }
    metadataBytes += TEXT_ENCODER.encode(link.uri).byteLength;
    if (metadataBytes > MAX_HYPERLINK_METADATA_BYTES) {
      limit("aggregate hyperlink metadata", metadataBytes);
    }
    const id = String(records.length);
    ids.set(sourceId, id);
    records.push(Object.freeze({ id, uri: link.uri }));
  }
  return Object.freeze({ records: Object.freeze(records), ids });
}

function normalizeSpans(
  spans: readonly CellFrameSpanInput[],
  columns: number,
  rows: number,
  styles: NormalizedStyleTable,
  links: NormalizedLinkTable,
): readonly NormalizedSpan[] {
  const count = spans.length;
  if (!Number.isSafeInteger(count) || count < 0) {
    malformed("a bounded span table", "<invalid>", "repair the frame spans and retry");
  }
  if (count > MAX_FRAME_CELLS) limit("frame spans", count);
  const ids = new Set<string>();
  const normalized: NormalizedSpan[] = [];
  let textBytes = 0;
  for (let index = 0; index < count; index += 1) {
    const span = spans[index];
    if (span === undefined) {
      malformed("a complete span record", "<missing>", "repair the frame spans and retry");
    }
    if (ids.has(span.id)) invalid("unique span IDs", span.id);
    ids.add(span.id);
    if (span.text.length < 1 || span.text.length > MAX_TEXT) {
      invalid("non-empty span text within the text limit", span.text);
    }
    const spanTextBytes = TEXT_ENCODER.encode(span.text).byteLength;
    if (spanTextBytes > MAX_FRAME_TEXT_BYTES - textBytes) {
      limit("aggregate frame text", textBytes + spanTextBytes);
    }
    textBytes += spanTextBytes;
    validateDimension(span.row, `span ${index} row`);
    validateDimension(span.startColumn, `span ${index} start column`);
    validateDimension(span.width, `span ${index} width`);
    if (span.width < 1) invalid("a positive span width", String(span.width));
    if (
      span.row >= rows ||
      span.startColumn >= columns ||
      span.width > columns - span.startColumn
    ) {
      invalid("a span fully contained by the frame viewport", span.id);
    }
    const styleId = resolveTableId(styles.ids, span.styleId ?? "0", "style ID");
    const linkId =
      span.linkId === undefined || span.linkId === null
        ? null
        : resolveTableId(links.ids, span.linkId, "link ID");
    validateIdentifier(span.semanticOwner, "semantic owner");
    if (span.hitOwner !== null) {
      validateIdentifier(span.hitOwner, "hit owner");
    }
    const sourceStart = normalizeOffset(span.sourceStart, `span ${index} source start`);
    const sourceEnd = normalizeOffset(span.sourceEnd, `span ${index} source end`);
    if (sourceStart !== null && sourceEnd !== null && sourceEnd < sourceStart) {
      invalid("source end not before source start", span.id);
    }
    normalized.push(
      Object.freeze({
        inputId: span.id,
        id: String(index),
        row: span.row,
        startColumn: span.startColumn,
        width: span.width,
        text: span.text,
        styleId,
        linkId,
        semanticOwner: span.semanticOwner,
        hitOwner: span.hitOwner,
        sourceStart,
        sourceEnd,
      }),
    );
  }
  return Object.freeze(normalized);
}

function normalizeCursor(
  cursor: CellFrameCursorInput | null,
  columns: number,
  rows: number,
): CellFrameCursorInput | null {
  if (cursor === null) return null;
  validateDimension(cursor.column, "cursor column");
  validateDimension(cursor.row, "cursor row");
  if (cursor.column >= columns || cursor.row >= rows) {
    invalid("a cursor inside the frame viewport", `${cursor.column},${cursor.row}`);
  }
  return Object.freeze({ ...cursor });
}

function normalizeAttributes(attributes: readonly FrameAttribute[]): readonly FrameAttribute[] {
  const count = attributes.length;
  if (!Number.isSafeInteger(count) || count < 0) {
    malformed(
      "a bounded style attribute list",
      "<invalid>",
      "repair the frame attributes and retry",
    );
  }
  if (count > STYLE_ATTRIBUTES.length) limit("style attributes", count);
  const unique = new Set<FrameAttribute>();
  for (let index = 0; index < count; index += 1) {
    const attribute = attributes[index];
    if (attribute === undefined) {
      malformed("a complete style attribute", "<missing>", "repair the frame attributes and retry");
    }
    if (!STYLE_ATTRIBUTES.includes(attribute)) invalid("known style attributes", attribute);
    if (unique.has(attribute)) invalid("unique style attributes", attribute);
    unique.add(attribute);
  }
  return Object.freeze([...unique]);
}

function internOwner(owner: string, ids: Map<string, string>, allocate: () => string): string {
  const existing = ids.get(owner);
  if (existing !== undefined) return existing;
  const id = allocate();
  ids.set(owner, id);
  return id;
}

function resolveTableId(ids: ReadonlyMap<string, string>, id: string, label: string): string {
  const resolved = ids.get(id);
  if (resolved === undefined) invalid(`a declared ${label}`, id);
  return resolved;
}

function normalizeUint64(value: string | bigint, label: string): string {
  let numeric: bigint;
  try {
    numeric = typeof value === "bigint" ? value : BigInt(value);
  } catch {
    invalid("a canonical unsigned 64-bit decimal ID", `${label}=${String(value)}`);
  }
  if (numeric < 0n || numeric > UINT64_MAX) {
    invalid("a canonical unsigned 64-bit decimal ID", `${label}=${String(value)}`);
  }
  return numeric.toString(10);
}

function normalizeOffset(value: number | null | undefined, label: string): number | null {
  if (value === undefined || value === null) return null;
  validateDimension(value, label);
  return value;
}

function validateHash(value: string, label: string): void {
  if (!HASH_PATTERN.test(value)) invalid("a lowercase SHA-256 digest", `${label}=${value}`);
}

function validateIdentifier(value: string, label: string): void {
  if (value.length > MAX_ID_LENGTH || !IDENTIFIER_PATTERN.test(value)) {
    invalid(`a safe ${label} between 1 and ${MAX_ID_LENGTH} characters`, value);
  }
}

function validateColorReference(value: string, label: string): void {
  if (/^#[0-9a-f]{6}$/iu.test(value)) {
    malformed(
      "a semantic or named terminal color reference",
      value,
      "use a semantic theme token or named terminal color; #RRGGBB requires a newer CellFrame contract",
    );
  }
  validateIdentifier(value, label);
}

function validateDimension(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION) limit(label, value);
}

function invalid(expected: string, received: string): never {
  throw new FrameInputError(
    "SYTUI_BOUNDARY_INVALID_UNICODE",
    expected,
    received,
    "repair the frame value and retry",
  );
}

function malformed(expected: string, received: string, remedy: string): never {
  throw new FrameInputError("SYTUI_BOUNDARY_MALFORMED_VALUE", expected, received, remedy);
}

function limit(label: string, received: number): never {
  throw new FrameInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the frame resource limit`,
    `${label}=${String(received)}`,
    "reduce the frame dimensions or table size and retry",
  );
}

function unsafe(label: string, received: number): never {
  throw new FrameInputError(
    "SYTUI_BOUNDARY_UNSAFE_NUMBER",
    `${label} as a non-negative safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded frame measurement",
  );
}

function frameFailure(cause: unknown): ContractResult<never> {
  try {
    if (cause instanceof FrameInputError) {
      return contractFailure({
        code: cause.code,
        class: cause.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
        operation: "schema.validate",
        expected: [cause.expected],
        received: [cause.received],
        remedy: cause.remedy,
        context: contractErrorContext({ contractId: "CellFrame", contractRevision: "0.2" }),
      });
    }
  } catch {
    // A thrown proxy must not escape while the boundary classifies its failure.
  }
  let received = "<unknown>";
  try {
    if (cause instanceof Error) received = `<${cause.name}>`;
  } catch {
    received = "<unknown>";
  }
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a valid immutable CellFrame"],
    received: [received],
    remedy: "repair the complete frame and retry",
    context: contractErrorContext({ contractId: "CellFrame", contractRevision: "0.2" }),
  });
}

function isCellCoordinate(frame: CellFrame, row: number, column: number): boolean {
  return (
    Number.isSafeInteger(row) &&
    Number.isSafeInteger(column) &&
    row >= 0 &&
    column >= 0 &&
    row < frame.rows &&
    column < frame.columns
  );
}
