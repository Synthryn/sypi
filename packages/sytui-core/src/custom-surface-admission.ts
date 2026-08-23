import type {
  CustomSurfaceRect,
  CustomSurfaceRenderedCell,
  CustomSurfaceRenderedRun,
  CustomSurfaceResolvedStyle,
  CustomSurfaceSnapshot,
  CustomSurfaceSnapshotBinding,
} from "./custom-surface.ts";
import { customSurfaceFallbackText } from "./render-shared.ts";
import { invalid, limit, unsafe } from "./custom-surface-errors.ts";
import { validateColorReference } from "./style-validation.ts";
import type { StyleAttribute } from "./style.ts";
import { segmentUnicode, type UnicodeProfileId } from "./unicode.ts";

const MAX_DIMENSION = 32_768;
const MAX_ALT_LENGTH = 16_384;
const MAX_OWNER_LENGTH = 128;
const MAX_STYLE_ATTRIBUTES = 5;
const MAX_CELLS = 65_536;
const MAX_RUNS = 4_096;
const MAX_OUTPUT_SPANS = 65_536;
const MAX_TEXT_UNITS = 1_000_000;
const MAX_TEXT_BYTES = 4_194_304;
export const CUSTOM_SURFACE_PROFILE = "sytui-unicode-17-narrow-v1" as const;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;
const STYLE_ATTRIBUTE_SET = new Set<string>(STYLE_ATTRIBUTES);
const TEXT_ENCODER = new TextEncoder();
const BRANDED_SNAPSHOTS = new WeakSet<object>();

interface SnapshotRecord {
  readonly [key: string]: unknown;
}

interface SnapshotAdmissionMetadata {
  readonly alt: string;
  readonly clipped: boolean;
  readonly clip: CustomSurfaceRect;
  readonly columns: number;
  readonly fallbackReason: "disposed" | "explicit" | null;
  readonly malformedTextClusters: number;
  readonly origin: Readonly<{ readonly column: number; readonly row: number }>;
  readonly profile: UnicodeProfileId;
  readonly protocol: string;
  readonly rows: number;
  readonly status: "fallback" | "rendered";
}

interface SnapshotEntryOptions {
  readonly clip: CustomSurfaceRect;
  readonly profile: UnicodeProfileId;
}

interface RenderState {
  readonly occupied: Set<string>;
  clipped: boolean;
  malformedTextClusters: number;
  outputSpans: number;
  textBytes: number;
  textUnits: number;
}

export function brandCustomSurfaceSnapshot(snapshot: CustomSurfaceSnapshot): CustomSurfaceSnapshot {
  BRANDED_SNAPSHOTS.add(snapshot);
  return snapshot;
}

export function admitCustomSurfaceSnapshot(
  input: unknown,
  binding: CustomSurfaceSnapshotBinding,
): CustomSurfaceSnapshot {
  if (isBrandedSnapshot(input)) {
    validateSnapshotBinding(input, binding);
    return input;
  }
  const source = snapshotRecordValue(input, "custom surface snapshot");
  const metadata = readSnapshotMetadata(source, binding);
  const rawCells = readSnapshotArray(
    snapshotProperty(source, "cells"),
    "custom surface cells",
    MAX_CELLS,
  );
  const rawRuns = readSnapshotArray(
    snapshotProperty(source, "runs"),
    "custom surface runs",
    MAX_RUNS,
  );
  if (rawCells.length + rawRuns.length > MAX_OUTPUT_SPANS) {
    limit("custom surface output spans", rawCells.length + rawRuns.length);
  }

  const state: RenderState = {
    clipped: false,
    malformedTextClusters: 0,
    occupied: new Set<string>(),
    outputSpans: 0,
    textBytes: 0,
    textUnits: 0,
  };
  const cells: CustomSurfaceRenderedCell[] = [];
  const runs: CustomSurfaceRenderedRun[] = [];
  for (const rawCell of rawCells) {
    admitSnapshotCell(rawCell, metadata, state, cells);
  }
  for (const rawRun of rawRuns) {
    admitSnapshotRun(rawRun, metadata, state, runs);
  }

  const accessibleText = requiredSnapshotString(
    source,
    "accessibleText",
    "custom surface accessible text",
  );
  if (accessibleText.length > MAX_TEXT_UNITS) {
    limit("custom surface accessible text units", accessibleText.length);
  }
  const projectedText = accessibleTextForSnapshot(
    cells,
    runs,
    customSurfaceFallbackText(metadata.protocol, metadata.alt),
  );
  if (accessibleText !== projectedText) {
    invalid("accessible text matching custom surface content", accessibleText);
  }
  validateSnapshotStatus(metadata, cells, runs);
  const admitted: CustomSurfaceSnapshot = Object.freeze({
    accessibleText,
    alt: metadata.alt,
    cells: Object.freeze(cells),
    clipped: metadata.clipped,
    clip: metadata.clip,
    columns: metadata.columns,
    fallbackReason: metadata.fallbackReason,
    kind: "custom-surface",
    malformedTextClusters: metadata.malformedTextClusters,
    origin: metadata.origin,
    protocol: metadata.protocol,
    rows: metadata.rows,
    runs: Object.freeze(runs),
    status: metadata.status,
  });
  return brandCustomSurfaceSnapshot(admitted);
}

export function bindCustomSurfaceSnapshotDimensions(
  snapshot: CustomSurfaceSnapshot,
  columns: number,
  rows: number,
): CustomSurfaceSnapshot {
  validateDimension(columns, "custom surface node columns", MAX_CELLS);
  validateDimension(rows, "custom surface node rows", MAX_CELLS);
  if (snapshot.columns !== columns || snapshot.rows !== rows) {
    invalid(
      "custom surface snapshot dimensions matching the scene node",
      `${snapshot.columns}x${snapshot.rows} != ${columns}x${rows}`,
    );
  }
  return snapshot;
}

function isBrandedSnapshot(value: unknown): value is CustomSurfaceSnapshot {
  return typeof value === "object" && value !== null && BRANDED_SNAPSHOTS.has(value);
}

function validateSnapshotBinding(
  snapshot: CustomSurfaceSnapshot,
  binding: CustomSurfaceSnapshotBinding,
): void {
  if (snapshot.protocol !== binding.protocol) {
    invalid("a custom surface protocol matching the scene node", snapshot.protocol);
  }
  if (snapshot.alt !== binding.alt) {
    invalid("custom surface alt text matching the scene node", snapshot.alt);
  }
}

function readSnapshotMetadata(
  source: SnapshotRecord,
  binding: CustomSurfaceSnapshotBinding,
): SnapshotAdmissionMetadata {
  const kind = requiredSnapshotString(source, "kind", "custom surface snapshot kind");
  if (kind !== "custom-surface") invalid("a custom-surface snapshot kind", kind);
  const status = requiredSnapshotString(source, "status", "custom surface snapshot status");
  if (status !== "rendered" && status !== "fallback") {
    invalid("a rendered or fallback custom surface snapshot status", status);
  }
  const protocol = requiredSnapshotString(source, "protocol", "custom surface protocol");
  const alt = requiredSnapshotString(source, "alt", "custom surface alt text");
  validateIdentifier(protocol, "custom surface protocol");
  if (alt.length < 1 || alt.length > MAX_ALT_LENGTH) {
    invalid(`alt text between 1 and ${MAX_ALT_LENGTH} characters`, alt);
  }
  if (protocol !== binding.protocol) {
    invalid("a custom surface protocol matching the scene node", protocol);
  }
  if (alt !== binding.alt) {
    invalid("custom surface alt text matching the scene node", alt);
  }

  const columns = requiredSnapshotNumber(source, "columns", "custom surface columns");
  const rows = requiredSnapshotNumber(source, "rows", "custom surface rows");
  validateDimension(columns, "custom surface snapshot columns", MAX_CELLS);
  validateDimension(rows, "custom surface snapshot rows", MAX_CELLS);
  const clip = normalizeSnapshotRect(snapshotProperty(source, "clip"), "surface clip");
  const origin = normalizeSnapshotPoint(snapshotProperty(source, "origin"), "surface origin");
  if (
    clip.column < 0 ||
    clip.row < 0 ||
    clip.column + clip.width > columns ||
    clip.row + clip.height > rows
  ) {
    invalid("a custom surface clip inside its dimensions", "outside snapshot dimensions");
  }

  const malformedTextClusters = requiredSnapshotNumber(
    source,
    "malformedTextClusters",
    "custom surface malformed text count",
  );
  if (!Number.isSafeInteger(malformedTextClusters) || malformedTextClusters < 0) {
    unsafe("custom surface malformed text count", malformedTextClusters);
  }
  const clipped = snapshotProperty(source, "clipped");
  if (typeof clipped !== "boolean") invalid("a custom surface clipped flag", typeof clipped);
  const fallbackReason = readFallbackReason(source, status);
  return {
    alt,
    clipped,
    clip,
    columns,
    fallbackReason,
    malformedTextClusters,
    origin,
    profile: CUSTOM_SURFACE_PROFILE,
    protocol,
    rows,
    status,
  };
}

function readFallbackReason(
  source: SnapshotRecord,
  status: "fallback" | "rendered",
): "disposed" | "explicit" | null {
  const reason = snapshotProperty(source, "fallbackReason");
  if (status === "fallback") {
    if (reason !== "disposed" && reason !== "explicit") {
      invalid("a disposed or explicit fallback reason", typeof reason);
    }
    return reason;
  }
  if (reason !== null) invalid("a null fallback reason for a rendered snapshot", typeof reason);
  return null;
}

function validateSnapshotStatus(
  metadata: SnapshotAdmissionMetadata,
  cells: readonly CustomSurfaceRenderedCell[],
  runs: readonly CustomSurfaceRenderedRun[],
): void {
  if (
    metadata.status === "fallback" &&
    (cells.length > 0 ||
      runs.length > 0 ||
      metadata.clipped ||
      metadata.malformedTextClusters !== 0)
  ) {
    invalid("an empty, unclipped fallback custom surface snapshot", "rendered content");
  }
}

function snapshotRecordValue(value: unknown, label: string): SnapshotRecord {
  if (!isSnapshotRecord(value)) {
    invalid(`a plain object for ${label}`, value === null ? "null" : typeof value);
  }
  return value;
}

function isSnapshotRecord(value: unknown): value is SnapshotRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return (
    Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null
  );
}

function snapshotProperty(record: SnapshotRecord, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) invalid(`a data property for custom surface ${key}`, "accessor");
  return descriptor.value;
}

function requiredSnapshotString(record: SnapshotRecord, key: string, label: string): string {
  const value = snapshotProperty(record, key);
  if (typeof value !== "string")
    invalid(`a string ${label}`, value === null ? "null" : typeof value);
  return value;
}

function requiredSnapshotNumber(record: SnapshotRecord, key: string, label: string): number {
  const value = snapshotProperty(record, key);
  if (typeof value !== "number") unsafe(label, Number.NaN);
  return value;
}

function normalizeSnapshotPoint(
  value: unknown,
  label: string,
): Readonly<{ readonly column: number; readonly row: number }> {
  const point = snapshotRecordValue(value, label);
  const column = requiredSnapshotNumber(point, "column", `${label} column`);
  const row = requiredSnapshotNumber(point, "row", `${label} row`);
  validateCoordinate(column, `${label} column`);
  validateCoordinate(row, `${label} row`);
  return Object.freeze({ column, row });
}

function normalizeSnapshotRect(value: unknown, label: string): CustomSurfaceRect {
  const rect = snapshotRecordValue(value, label);
  const column = requiredSnapshotNumber(rect, "column", `${label} column`);
  const row = requiredSnapshotNumber(rect, "row", `${label} row`);
  const width = requiredSnapshotNumber(rect, "width", `${label} width`);
  const height = requiredSnapshotNumber(rect, "height", `${label} height`);
  validateCoordinate(column, `${label} column`);
  validateCoordinate(row, `${label} row`);
  if (!Number.isSafeInteger(width) || width < 0) unsafe(`${label} width`, width);
  if (!Number.isSafeInteger(height) || height < 0) unsafe(`${label} height`, height);
  if (width > MAX_DIMENSION) limit(`${label} width`, width);
  if (height > MAX_DIMENSION) limit(`${label} height`, height);
  return Object.freeze({ column, height, row, width });
}

function readSnapshotArray(value: unknown, label: string, maximum: number): readonly unknown[] {
  if (!Array.isArray(value))
    invalid(`an array for ${label}`, value === null ? "null" : typeof value);
  const descriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    typeof descriptor.value !== "number"
  ) {
    invalid(`a data length for ${label}`, "accessor");
  }
  if (!Number.isSafeInteger(descriptor.value) || descriptor.value < 0)
    unsafe(`${label} length`, descriptor.value);
  if (descriptor.value > maximum) limit(label, descriptor.value);
  const entries: unknown[] = [];
  for (let index = 0; index < descriptor.value; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(value, String(index));
    if (entry === undefined || !("value" in entry)) {
      invalid(`dense ${label}`, `missing or accessor entry ${index}`);
    }
    entries.push(entry.value);
  }
  return entries;
}

function admitSnapshotCell(
  value: unknown,
  options: SnapshotEntryOptions,
  state: RenderState,
  output: CustomSurfaceRenderedCell[],
): void {
  const cell = snapshotRecordValue(value, "custom surface cell");
  const text = requiredSnapshotString(cell, "text", "custom surface cell text");
  if (text.length === 0) invalid("non-empty custom surface cell text", "empty");
  const segmentation = segmentSnapshotText(text, options.profile, state);
  const cluster = segmentation.clusters[0];
  if (
    segmentation.clusters.length !== 1 ||
    cluster === undefined ||
    cluster.kind === "hard-break" ||
    cluster.width < 1 ||
    cluster.width > 2
  ) {
    invalid("one non-breaking Unicode grapheme cluster per custom surface cell", text);
  }
  const width = requiredSnapshotNumber(cell, "width", "custom surface cell width");
  if (width !== cluster.width) {
    invalid(`cell width ${cluster.width} for the selected Unicode profile`, String(width));
  }
  const column = requiredSnapshotNumber(cell, "column", "custom surface cell column");
  const row = requiredSnapshotNumber(cell, "row", "custom surface cell row");
  validateCoordinate(column, "cell column");
  validateCoordinate(row, "cell row");
  validateVisible(options.clip, row, column, width, "cells");
  reserve(state, row, column, width);
  pushOutput(state, output.length + 1);
  output.push(
    Object.freeze({
      column,
      hitOwner: normalizeHitOwner(snapshotProperty(cell, "hitOwner")),
      row,
      semanticOwner: normalizeOwner(snapshotProperty(cell, "semanticOwner"), "cell semantic owner"),
      style: normalizeSnapshotStyle(snapshotProperty(cell, "style")),
      text: cluster.text,
      width,
    }),
  );
}

function admitSnapshotRun(
  value: unknown,
  options: SnapshotEntryOptions,
  state: RenderState,
  output: CustomSurfaceRenderedRun[],
): void {
  const run = snapshotRecordValue(value, "custom surface run");
  const text = requiredSnapshotString(run, "text", "custom surface run text");
  if (text.length === 0) invalid("non-empty custom surface run text", "empty");
  const segmentation = segmentSnapshotText(text, options.profile, state);
  let width = 0;
  for (const cluster of segmentation.clusters) {
    if (cluster.kind === "hard-break" || cluster.width < 1 || cluster.width > 2) {
      invalid("custom surface runs without hard breaks and with bounded cells", text);
    }
    width += cluster.width;
    if (width > MAX_DIMENSION) limit("custom surface run width", width);
  }
  const recordedWidth = requiredSnapshotNumber(run, "width", "custom surface run width");
  if (recordedWidth !== width) {
    invalid("custom surface run width matching its grapheme cells", String(recordedWidth));
  }
  const column = requiredSnapshotNumber(run, "column", "custom surface run column");
  const row = requiredSnapshotNumber(run, "row", "custom surface run row");
  validateCoordinate(column, "run column");
  validateCoordinate(row, "run row");
  validateVisible(options.clip, row, column, width, "runs");
  reserve(state, row, column, width);
  pushOutput(state, output.length + 1);
  output.push(
    Object.freeze({
      column,
      hitOwner: normalizeHitOwner(snapshotProperty(run, "hitOwner")),
      row,
      semanticOwner: normalizeOwner(snapshotProperty(run, "semanticOwner"), "run semantic owner"),
      style: normalizeSnapshotStyle(snapshotProperty(run, "style")),
      text: segmentation.clusters.map((cluster) => cluster.text).join(""),
      width,
    }),
  );
}

function segmentSnapshotText(text: string, profile: UnicodeProfileId, state: RenderState) {
  const result = segmentUnicode({ profile, text });
  if (!result.ok) invalid("Unicode text accepted by the selected profile", "invalid segmentation");
  state.malformedTextClusters += result.value.diagnostics.reduce(
    (count, diagnostic) => count + diagnostic.count,
    0,
  );
  addTextBudget(state, text);
  return result.value;
}

function addTextBudget(state: RenderState, text: string): void {
  if (text.length > MAX_TEXT_UNITS - state.textUnits) {
    limit("custom surface text units", state.textUnits + text.length);
  }
  const bytes = TEXT_ENCODER.encode(text).byteLength;
  if (bytes > MAX_TEXT_BYTES - state.textBytes) {
    limit("custom surface text bytes", state.textBytes + bytes);
  }
  state.textUnits += text.length;
  state.textBytes += bytes;
}

function normalizeSnapshotStyle(value: unknown): CustomSurfaceResolvedStyle {
  if (value === undefined) {
    return Object.freeze({
      attributes: Object.freeze([]),
      background: "default",
      foreground: "default",
    });
  }
  const style = snapshotRecordValue(value, "custom surface style");
  const foreground = snapshotProperty(style, "foreground");
  const background = snapshotProperty(style, "background");
  if (foreground !== undefined && typeof foreground !== "string") {
    invalid("a string style foreground", typeof foreground);
  }
  if (background !== undefined && typeof background !== "string") {
    invalid("a string style background", typeof background);
  }
  const rawAttributes = snapshotProperty(style, "attributes");
  const attributes = normalizeSnapshotAttributes(rawAttributes);
  const normalizedForeground = foreground ?? "default";
  const normalizedBackground = background ?? "default";
  try {
    validateColorReference(normalizedForeground, "custom surface foreground");
    validateColorReference(normalizedBackground, "custom surface background");
  } catch (cause: unknown) {
    if (cause instanceof Error)
      invalid("a valid terminal color or semantic color token", `<${cause.name}>`);
    throw cause;
  }
  return Object.freeze({
    attributes: Object.freeze(attributes),
    background: normalizedBackground,
    foreground: normalizedForeground,
  });
}

function normalizeSnapshotAttributes(value: unknown): StyleAttribute[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid("a style attribute array", typeof value);
  const descriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    typeof descriptor.value !== "number"
  ) {
    invalid("a data style attribute length", "accessor");
  }
  if (!Number.isSafeInteger(descriptor.value) || descriptor.value < 0)
    unsafe("style attributes length", descriptor.value);
  if (descriptor.value > MAX_STYLE_ATTRIBUTES) limit("style attributes", descriptor.value);
  const attributes: StyleAttribute[] = [];
  for (let index = 0; index < descriptor.value; index += 1) {
    const attributeDescriptor = Object.getOwnPropertyDescriptor(value, String(index));
    const attribute =
      typeof attributeDescriptor?.value === "string" ? attributeDescriptor.value : undefined;
    if (
      attributeDescriptor === undefined ||
      !("value" in attributeDescriptor) ||
      !isStyleAttribute(attribute)
    ) {
      invalid("bold, dim, inverse, italic, or underline style attributes", typeof attribute);
    }
    if (attributes.includes(attribute)) invalid("unique style attributes", attribute);
    attributes.push(attribute);
  }
  return attributes;
}

function isStyleAttribute(value: unknown): value is StyleAttribute {
  return typeof value === "string" && STYLE_ATTRIBUTE_SET.has(value);
}

function normalizeOwner(value: unknown, label: string): string {
  if (value === undefined) return "custom-surface";
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_OWNER_LENGTH) {
    invalid(`a bounded ${label}`, typeof value);
  }
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
  return value;
}

function normalizeHitOwner(value: unknown): string | null {
  return value === null || value === undefined ? null : normalizeOwner(value, "hit owner");
}

function validateIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
}

function validateDimension(value: number, label: string, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION || value > maximum) limit(label, value);
}

function validateCoordinate(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) unsafe(label, value);
  if (Math.abs(value) > MAX_DIMENSION) limit(label, value);
}

function validateVisible(
  clip: CustomSurfaceRect,
  row: number,
  column: number,
  width: number,
  label: string,
): void {
  if (
    row < clip.row ||
    row >= clip.row + clip.height ||
    column < clip.column ||
    column + width > clip.column + clip.width
  ) {
    invalid(`custom surface ${label} inside the snapshot clip`, `${column},${row}`);
  }
}

function reserve(state: RenderState, row: number, column: number, width: number): void {
  for (let offset = 0; offset < width; offset += 1) {
    const key = `${row}:${column + offset}`;
    if (state.occupied.has(key)) invalid("non-overlapping custom surface paints", key);
  }
  for (let offset = 0; offset < width; offset += 1) {
    state.occupied.add(`${row}:${column + offset}`);
  }
}

function pushOutput(state: RenderState, next: number): void {
  if (next > MAX_OUTPUT_SPANS) limit("custom surface output spans", next);
  state.outputSpans = next;
}

function accessibleTextForSnapshot(
  cells: readonly CustomSurfaceRenderedCell[],
  runs: readonly CustomSurfaceRenderedRun[],
  fallbackText: string,
): string {
  const entries = [...cells, ...runs].toSorted(
    (left, right) => left.row - right.row || left.column - right.column,
  );
  const text = entries.map((entry) => entry.text).join("");
  return text.length > 0 ? text : fallbackText;
}
