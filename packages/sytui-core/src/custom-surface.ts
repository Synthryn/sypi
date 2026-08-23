import { contractSuccess, type ContractResult } from "@sytui/spec";

import {
  customSurfaceFailure,
  CustomSurfaceInputError,
  invalid,
  limit,
  unsafe,
} from "./custom-surface-errors.ts";
import { brandCustomSurfaceSnapshot, CUSTOM_SURFACE_PROFILE } from "./custom-surface-admission.ts";
import { customSurfaceFallbackText } from "./render-shared.ts";
import { validateColorReference } from "./style-validation.ts";
import type { StyleAttribute } from "./style.ts";
import { segmentUnicode, type UnicodeProfileId } from "./unicode.ts";

const MAX_DIMENSION = 32_768;
const MAX_ALT_LENGTH = 16_384;
const MAX_OWNER_LENGTH = 128;
const MAX_STYLE_ATTRIBUTES = 5;
const MAX_DEFAULT_RUNS = 4_096;
const MAX_DEFAULT_CELLS = 65_536;
const MAX_DEFAULT_TEXT_UNITS = 1_000_000;
const MAX_DEFAULT_TEXT_BYTES = 4_194_304;
const MAX_DEFAULT_OUTPUT_SPANS = 65_536;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;
const STYLE_ATTRIBUTE_SET = new Set<string>(STYLE_ATTRIBUTES);
const TEXT_ENCODER = new TextEncoder();

export const CUSTOM_SURFACE_DEFAULT_LIMITS = Object.freeze({
  maxCells: MAX_DEFAULT_CELLS,
  maxOutputSpans: MAX_DEFAULT_OUTPUT_SPANS,
  maxRuns: MAX_DEFAULT_RUNS,
  maxTextBytes: MAX_DEFAULT_TEXT_BYTES,
  maxTextUnits: MAX_DEFAULT_TEXT_UNITS,
});

export interface CustomSurfaceLimits {
  readonly maxCells?: number;
  readonly maxOutputSpans?: number;
  readonly maxRuns?: number;
  readonly maxTextBytes?: number;
  readonly maxTextUnits?: number;
}

export interface CustomSurfaceStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly attributes?: readonly StyleAttribute[];
}

export interface CustomSurfaceCell {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width?: number;
  readonly style?: CustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export interface CustomSurfaceRun {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly wrap?: boolean;
  readonly style?: CustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export interface CustomSurfaceContent {
  readonly cells?: readonly CustomSurfaceCell[];
  readonly runs?: readonly CustomSurfaceRun[];
}

export interface CustomSurfaceRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface CustomSurfacePoint {
  readonly column: number;
  readonly row: number;
}

export interface CustomSurfaceRenderOptions {
  readonly columns: number;
  readonly rows: number;
  readonly clip?: CustomSurfaceRect;
  readonly origin?: CustomSurfacePoint;
  readonly profile?: UnicodeProfileId;
}

export interface CustomSurfaceRenderContext {
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly clip: CustomSurfaceRect;
  readonly origin: CustomSurfacePoint;
  readonly profile: UnicodeProfileId;
  readonly fallbackText: string;
}

export interface CustomSurfaceRenderedCell {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
  readonly style: CustomSurfaceResolvedStyle;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
}

export interface CustomSurfaceRenderedRun {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
  readonly style: CustomSurfaceResolvedStyle;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
}

export interface CustomSurfaceResolvedStyle {
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly StyleAttribute[];
}

export interface CustomSurfaceSnapshot {
  readonly kind: "custom-surface";
  readonly status: "fallback" | "rendered";
  readonly fallbackReason: "disposed" | "explicit" | null;
  readonly protocol: string;
  readonly alt: string;
  readonly accessibleText: string;
  readonly columns: number;
  readonly rows: number;
  readonly clip: CustomSurfaceRect;
  readonly origin: CustomSurfacePoint;
  readonly cells: readonly CustomSurfaceRenderedCell[];
  readonly runs: readonly CustomSurfaceRenderedRun[];
  readonly clipped: boolean;
  readonly malformedTextClusters: number;
}

export interface CustomSurfaceSnapshotBinding {
  readonly alt: string;
  readonly protocol: string;
}

/** Scene-node IDs are the only lookup key; registration remains app-local. */
export type CustomSurfaceSnapshotMap =
  | ReadonlyMap<string, CustomSurfaceSnapshot>
  | Readonly<Record<string, CustomSurfaceSnapshot>>;

export {
  admitCustomSurfaceSnapshot,
  bindCustomSurfaceSnapshotDimensions,
} from "./custom-surface-admission.ts";

export interface CustomSurface<Slot> {
  readonly protocol: string;
  readonly fallbackText: string;
  readonly disposed: boolean;
  render(slot: Slot, options: CustomSurfaceRenderOptions): ContractResult<CustomSurfaceSnapshot>;
  fallback(options: CustomSurfaceRenderOptions): ContractResult<CustomSurfaceSnapshot>;
  dispose(): ContractResult<CustomSurfaceDisposalReceipt>;
}

export interface CustomSurfaceDisposalReceipt {
  readonly disposed: true;
  readonly callbackInvoked: boolean;
}

export interface CustomSurfaceOptions<Slot> {
  readonly protocol: string;
  readonly alt: string;
  readonly render: (slot: Slot, context: CustomSurfaceRenderContext) => CustomSurfaceContent;
  readonly limits?: CustomSurfaceLimits;
  readonly onDispose?: () => void;
}

export function createCustomSurface<Slot>(
  options: CustomSurfaceOptions<Slot>,
): ContractResult<CustomSurface<Slot>> {
  try {
    validateOptions(options);
    const limits = normalizeLimits(options.limits);
    const protocol = options.protocol;
    const fallbackText = customSurfaceFallbackText(protocol, options.alt);
    let disposed = false;
    let callbackInvoked = false;
    let disposalResult: ContractResult<CustomSurfaceDisposalReceipt> | null = null;

    const surface: CustomSurface<Slot> = {
      get disposed(): boolean {
        return disposed;
      },
      fallbackText,
      protocol,
      render(slot, renderOptions): ContractResult<CustomSurfaceSnapshot> {
        if (disposed) {
          return fallbackSnapshot(protocol, options.alt, renderOptions, limits, "disposed");
        }
        try {
          const normalizedOptions = normalizeRenderOptions(renderOptions, limits);
          const context = Object.freeze({
            clip: normalizedOptions.clip,
            fallbackText,
            origin: normalizedOptions.origin,
            profile: normalizedOptions.profile,
            viewport: Object.freeze({
              columns: normalizedOptions.columns,
              rows: normalizedOptions.rows,
            }),
          });
          const content = options.render(slot, context);
          return contractSuccess(
            normalizeSnapshot(protocol, options.alt, normalizedOptions, content, limits),
          );
        } catch (cause: unknown) {
          return customSurfaceFailure(cause);
        }
      },
      fallback(renderOptions): ContractResult<CustomSurfaceSnapshot> {
        try {
          const normalizedOptions = normalizeRenderOptions(renderOptions, limits);
          return fallbackSnapshot(protocol, options.alt, normalizedOptions, limits, "explicit");
        } catch (cause: unknown) {
          return customSurfaceFailure(cause);
        }
      },
      dispose(): ContractResult<CustomSurfaceDisposalReceipt> {
        if (disposalResult !== null) return disposalResult;
        disposed = true;
        callbackInvoked = options.onDispose !== undefined;
        try {
          options.onDispose?.();
          disposalResult = contractSuccess(
            Object.freeze({ disposed: true, callbackInvoked }) as CustomSurfaceDisposalReceipt,
          );
        } catch (cause: unknown) {
          disposalResult = customSurfaceFailure(cause);
        }
        return disposalResult;
      },
    };
    return contractSuccess(Object.freeze(surface));
  } catch (cause: unknown) {
    return customSurfaceFailure(cause);
  }
}

export const createCustomSurfaceExtension = createCustomSurface;

function validateOptions<Slot>(options: CustomSurfaceOptions<Slot>): void {
  if (options === null || typeof options !== "object") {
    invalid("a custom surface options object", "non-object");
  }
  if (typeof options.protocol !== "string") {
    invalid("a string custom surface protocol", typeof options.protocol);
  }
  if (typeof options.alt !== "string") {
    invalid("a string custom surface alt text", typeof options.alt);
  }
  validateIdentifier(options.protocol, "custom surface protocol");
  if (options.alt.length < 1 || options.alt.length > MAX_ALT_LENGTH) {
    invalid(`alt text between 1 and ${MAX_ALT_LENGTH} characters`, options.alt);
  }
  if (typeof options.render !== "function")
    invalid("a custom surface render callback", "non-function");
  if (options.onDispose !== undefined && typeof options.onDispose !== "function") {
    invalid("a custom surface disposal callback", "non-function");
  }
}

function normalizeLimits(input: CustomSurfaceLimits | undefined): Required<CustomSurfaceLimits> {
  const limits = {
    maxCells: input?.maxCells ?? MAX_DEFAULT_CELLS,
    maxOutputSpans: input?.maxOutputSpans ?? MAX_DEFAULT_OUTPUT_SPANS,
    maxRuns: input?.maxRuns ?? MAX_DEFAULT_RUNS,
    maxTextBytes: input?.maxTextBytes ?? MAX_DEFAULT_TEXT_BYTES,
    maxTextUnits: input?.maxTextUnits ?? MAX_DEFAULT_TEXT_UNITS,
  };
  for (const [label, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) unsafe(label, value);
  }
  if (limits.maxCells > MAX_DEFAULT_CELLS) limit("custom surface cells", limits.maxCells);
  if (limits.maxRuns > MAX_DEFAULT_RUNS) limit("custom surface runs", limits.maxRuns);
  if (limits.maxOutputSpans > MAX_DEFAULT_OUTPUT_SPANS) {
    limit("custom surface output spans", limits.maxOutputSpans);
  }
  if (limits.maxTextUnits > MAX_DEFAULT_TEXT_UNITS) {
    limit("custom surface text units", limits.maxTextUnits);
  }
  if (limits.maxTextBytes > MAX_DEFAULT_TEXT_BYTES) {
    limit("custom surface text bytes", limits.maxTextBytes);
  }
  return limits;
}

function normalizeRenderOptions(
  options: CustomSurfaceRenderOptions,
  limits: Required<CustomSurfaceLimits>,
): NormalizedRenderOptions {
  if (options === null || typeof options !== "object") {
    invalid("custom surface render options", "non-object");
  }
  validateDimension(options.columns, "custom surface columns", limits.maxCells);
  validateDimension(options.rows, "custom surface rows", limits.maxCells);
  const origin = normalizePoint(options.origin ?? { column: 0, row: 0 }, "surface origin");
  const requestedClip = options.clip ?? {
    column: 0,
    height: options.rows,
    row: 0,
    width: options.columns,
  };
  const clip = normalizeRect(requestedClip, "surface clip");
  const intersected = intersectRect(clip, {
    column: 0,
    row: 0,
    width: options.columns,
    height: options.rows,
  });
  return Object.freeze({
    clip: intersected,
    columns: options.columns,
    origin,
    profile: options.profile ?? CUSTOM_SURFACE_PROFILE,
    rows: options.rows,
  });
}

interface NormalizedRenderOptions {
  readonly clip: CustomSurfaceRect;
  readonly columns: number;
  readonly origin: CustomSurfacePoint;
  readonly profile: UnicodeProfileId;
  readonly rows: number;
}

function normalizeSnapshot(
  protocol: string,
  alt: string,
  options: Readonly<{
    readonly clip: CustomSurfaceRect;
    readonly columns: number;
    readonly origin: CustomSurfacePoint;
    readonly profile: UnicodeProfileId;
    readonly rows: number;
  }>,
  content: CustomSurfaceContent,
  limits: Required<CustomSurfaceLimits>,
): CustomSurfaceSnapshot {
  if (content === null || typeof content !== "object") {
    invalid("a custom surface content object", "non-object");
  }
  const rawCells: unknown = content.cells ?? [];
  const rawRuns: unknown = content.runs ?? [];
  if (!isCustomSurfaceCellArray(rawCells)) invalid("a custom surface cell array", "non-array");
  if (!isCustomSurfaceRunArray(rawRuns)) invalid("a custom surface run array", "non-array");
  const cells = rawCells;
  const runs = rawRuns;
  if (cells.length > limits.maxCells) limit("custom surface cell count", cells.length);
  if (runs.length > limits.maxRuns) limit("custom surface run count", runs.length);

  const state: RenderState = {
    clipped: false,
    malformedTextClusters: 0,
    occupied: new Set<string>(),
    textBytes: 0,
    textUnits: 0,
    outputSpans: 0,
  };
  const normalizedCells: CustomSurfaceRenderedCell[] = [];
  const normalizedRuns: CustomSurfaceRenderedRun[] = [];
  for (const cell of cells) {
    normalizeCell(cell, options, limits, state, normalizedCells);
  }
  for (const run of runs) {
    normalizeRun(run, options, limits, state, normalizedRuns);
  }
  const textProjection = accessibleText(
    normalizedCells,
    normalizedRuns,
    customSurfaceFallbackText(protocol, alt),
  );
  const snapshot = Object.freeze({
    accessibleText: textProjection,
    alt,
    cells: Object.freeze(normalizedCells),
    clipped: state.clipped,
    clip: options.clip,
    columns: options.columns,
    fallbackReason: null,
    kind: "custom-surface",
    malformedTextClusters: state.malformedTextClusters,
    origin: options.origin,
    protocol,
    rows: options.rows,
    runs: Object.freeze(normalizedRuns),
    status: "rendered",
  });
  return brandCustomSurfaceSnapshot(snapshot);
}

function isCustomSurfaceCellArray(value: unknown): value is readonly CustomSurfaceCell[] {
  return Array.isArray(value);
}

function isCustomSurfaceRunArray(value: unknown): value is readonly CustomSurfaceRun[] {
  return Array.isArray(value);
}

interface RenderState {
  readonly occupied: Set<string>;
  clipped: boolean;
  malformedTextClusters: number;
  outputSpans: number;
  textBytes: number;
  textUnits: number;
}

function normalizeCell(
  cell: CustomSurfaceCell,
  options: Readonly<{
    readonly clip: CustomSurfaceRect;
    readonly origin: CustomSurfacePoint;
    readonly profile: UnicodeProfileId;
  }>,
  limits: Required<CustomSurfaceLimits>,
  state: RenderState,
  output: CustomSurfaceRenderedCell[],
): void {
  if (cell === null || typeof cell !== "object") invalid("a custom surface cell", "non-object");
  const text = normalizeText(cell.text, "cell text", limits, state);
  const segmentation = segmentText(text, options.profile, state);
  if (segmentation.clusters.length !== 1 || segmentation.clusters[0]?.kind === "hard-break") {
    invalid("one non-breaking Unicode grapheme cluster per custom surface cell", text);
  }
  const cluster = segmentation.clusters[0];
  if (cluster === undefined || cluster.width < 1 || cluster.width > 2) {
    invalid("a one- or two-column Unicode cell", text);
  }
  const width = cell.width ?? cluster.width;
  if (width !== cluster.width) {
    invalid(`cell width ${cluster.width} for the selected Unicode profile`, String(width));
  }
  validateCoordinate(cell.column, "cell column");
  validateCoordinate(cell.row, "cell row");
  const column = options.origin.column + cell.column;
  const row = options.origin.row + cell.row;
  const style = normalizeStyle(cell.style);
  const semanticOwner = normalizeOwner(cell.semanticOwner, "cell semantic owner", "custom-surface");
  const hitOwner = normalizeHitOwner(cell.hitOwner);
  if (!isVisible(options.clip, row, column, width)) {
    state.clipped = true;
    return;
  }
  reserve(state, options.clip, row, column, width);
  pushOutput(state, limits, output.length + 1);
  output.push(
    Object.freeze({
      column,
      hitOwner,
      row,
      semanticOwner,
      style,
      text: cluster.text,
      width,
    }),
  );
}

function normalizeRun(
  run: CustomSurfaceRun,
  options: Readonly<{
    readonly clip: CustomSurfaceRect;
    readonly columns: number;
    readonly origin: CustomSurfacePoint;
    readonly profile: UnicodeProfileId;
    readonly rows: number;
  }>,
  limits: Required<CustomSurfaceLimits>,
  state: RenderState,
  output: CustomSurfaceRenderedRun[],
): void {
  if (run === null || typeof run !== "object") invalid("a custom surface run", "non-object");
  const text = normalizeText(run.text, "run text", limits, state);
  if (text.length === 0) return;
  validateCoordinate(run.column, "run column");
  validateCoordinate(run.row, "run row");
  const style = normalizeStyle(run.style);
  const semanticOwner = normalizeOwner(run.semanticOwner, "run semantic owner", "custom-surface");
  const hitOwner = normalizeHitOwner(run.hitOwner);
  const segmentation = segmentText(text, options.profile, state);
  const baseColumn = options.origin.column + run.column;
  let column = baseColumn;
  let row = options.origin.row + run.row;
  let current: MutableRun | null = null;
  const flush = (): void => {
    if (current === null) return;
    pushOutput(state, limits, output.length + 1);
    output.push(
      Object.freeze({
        column: current.column,
        hitOwner: current.hitOwner,
        row: current.row,
        semanticOwner: current.semanticOwner,
        style: current.style,
        text: current.text,
        width: current.width,
      }),
    );
    current = null;
  };
  for (const cluster of segmentation.clusters) {
    if (cluster.kind === "hard-break") {
      flush();
      row += 1;
      column = baseColumn;
      if (row >= options.rows) state.clipped = true;
      continue;
    }
    const width = cluster.width;
    if (width < 1 || width > 2) {
      state.clipped = true;
      continue;
    }
    if (run.wrap === true && column >= options.columns) {
      flush();
      row += 1;
      column = baseColumn;
    } else if (run.wrap === true && column >= 0 && column + width > options.columns) {
      flush();
      row += 1;
      column = baseColumn;
    }
    if (!isVisible(options.clip, row, column, width)) {
      state.clipped = true;
      column += width;
      continue;
    }
    reserve(state, options.clip, row, column, width);
    const adjacent =
      current !== null &&
      current.row === row &&
      current.column + current.width === column &&
      current.style === style &&
      current.semanticOwner === semanticOwner &&
      current.hitOwner === hitOwner;
    if (adjacent && current !== null) {
      current.text += cluster.text;
      current.width += width;
    } else {
      flush();
      current = {
        column,
        hitOwner,
        row,
        semanticOwner,
        style,
        text: cluster.text,
        width,
      };
    }
    column += width;
  }
  flush();
}

interface MutableRun {
  column: number;
  hitOwner: string | null;
  row: number;
  semanticOwner: string;
  style: CustomSurfaceResolvedStyle;
  text: string;
  width: number;
}

function segmentText(text: string, profile: UnicodeProfileId, state: RenderState) {
  const result = segmentUnicode({ profile, text });
  if (!result.ok) {
    throw new CustomSurfaceInputError(
      "SYTUI_BOUNDARY_INVALID_UNICODE",
      "Unicode text accepted by the selected profile",
      "invalid Unicode segmentation",
    );
  }
  state.malformedTextClusters += result.value.diagnostics.reduce(
    (count, diagnostic) => count + diagnostic.count,
    0,
  );
  return result.value;
}

function normalizeText(
  value: string,
  label: string,
  limits: Required<CustomSurfaceLimits>,
  state: RenderState,
): string {
  if (typeof value !== "string") invalid(`a string ${label}`, typeof value);
  if (value.length > limits.maxTextUnits - state.textUnits) {
    limit("custom surface text units", state.textUnits + value.length);
  }
  const bytes = TEXT_ENCODER.encode(value).byteLength;
  if (bytes > limits.maxTextBytes - state.textBytes) {
    limit("custom surface text bytes", state.textBytes + bytes);
  }
  state.textUnits += value.length;
  state.textBytes += bytes;
  return value;
}

function normalizeStyle(style: CustomSurfaceStyle | undefined): CustomSurfaceResolvedStyle {
  if (style !== undefined && (style === null || typeof style !== "object")) {
    invalid("a custom surface style object", "non-object");
  }
  const foreground = style?.foreground ?? "default";
  const background = style?.background ?? "default";
  if (typeof foreground !== "string") invalid("a string style foreground", typeof foreground);
  if (typeof background !== "string") invalid("a string style background", typeof background);
  try {
    validateColorReference(foreground, "custom surface foreground");
    validateColorReference(background, "custom surface background");
  } catch (cause: unknown) {
    if (cause instanceof Error) {
      invalid("a valid terminal color or semantic color token", `<${cause.name}>`);
    }
    throw cause;
  }
  const rawAttributes: unknown = style?.attributes ?? [];
  if (!Array.isArray(rawAttributes)) invalid("a style attribute array", "non-array");
  const attributes: readonly unknown[] = rawAttributes;
  if (attributes.length > MAX_STYLE_ATTRIBUTES) limit("style attributes", attributes.length);
  const normalizedAttributes: StyleAttribute[] = [];
  for (const attribute of attributes) {
    if (!isStyleAttribute(attribute)) {
      invalid(
        "bold, dim, inverse, italic, or underline style attributes",
        typeof attribute === "string" ? attribute : `<${typeof attribute}>`,
      );
    }
    if (normalizedAttributes.includes(attribute)) {
      invalid("unique style attributes", attribute);
    }
    normalizedAttributes.push(attribute);
  }
  return Object.freeze({
    attributes: Object.freeze(normalizedAttributes),
    background,
    foreground,
  });
}

function isStyleAttribute(value: unknown): value is StyleAttribute {
  return typeof value === "string" && STYLE_ATTRIBUTE_SET.has(value);
}

function normalizeOwner(value: string | undefined, label: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_OWNER_LENGTH) {
    invalid(`a bounded ${label}`, value);
  }
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
  return value;
}

function normalizeHitOwner(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return normalizeOwner(value, "hit owner", "custom-surface");
}

function validateIdentifier(value: string, label: string): void {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    invalid(`a safe ${label}`, value);
  }
}

function validateDimension(value: number, label: string, cellLimit: number): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION) limit(label, value);
  if (value > cellLimit) limit(label, value);
}

function validateCoordinate(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) unsafe(label, value);
  if (Math.abs(value) > MAX_DIMENSION) limit(label, value);
}

function normalizePoint(value: CustomSurfacePoint, label: string): CustomSurfacePoint {
  if (value === null || typeof value !== "object") invalid(`a ${label} point`, "non-object");
  validateCoordinate(value.column, `${label} column`);
  validateCoordinate(value.row, `${label} row`);
  return Object.freeze({ column: value.column, row: value.row });
}

function normalizeRect(value: CustomSurfaceRect, label: string): CustomSurfaceRect {
  if (value === null || typeof value !== "object") invalid(`a ${label} rectangle`, "non-object");
  validateCoordinate(value.column, `${label} column`);
  validateCoordinate(value.row, `${label} row`);
  if (!Number.isSafeInteger(value.width) || value.width < 0) unsafe(`${label} width`, value.width);
  if (!Number.isSafeInteger(value.height) || value.height < 0)
    unsafe(`${label} height`, value.height);
  if (value.width > MAX_DIMENSION) limit(`${label} width`, value.width);
  if (value.height > MAX_DIMENSION) limit(`${label} height`, value.height);
  return Object.freeze({
    column: value.column,
    height: value.height,
    row: value.row,
    width: value.width,
  });
}

function intersectRect(left: CustomSurfaceRect, right: CustomSurfaceRect): CustomSurfaceRect {
  const startColumn = Math.max(left.column, right.column);
  const startRow = Math.max(left.row, right.row);
  const endColumn = Math.min(left.column + left.width, right.column + right.width);
  const endRow = Math.min(left.row + left.height, right.row + right.height);
  return Object.freeze({
    column: startColumn,
    height: Math.max(0, endRow - startRow),
    row: startRow,
    width: Math.max(0, endColumn - startColumn),
  });
}

function isVisible(rect: CustomSurfaceRect, row: number, column: number, width: number): boolean {
  return (
    row >= rect.row &&
    row < rect.row + rect.height &&
    column >= rect.column &&
    column + width <= rect.column + rect.width
  );
}

function reserve(
  state: RenderState,
  clip: CustomSurfaceRect,
  row: number,
  column: number,
  width: number,
): void {
  if (!isVisible(clip, row, column, width)) return;
  for (let offset = 0; offset < width; offset += 1) {
    const key = `${row}:${column + offset}`;
    if (state.occupied.has(key)) invalid("non-overlapping custom surface paints", key);
  }
  for (let offset = 0; offset < width; offset += 1) {
    state.occupied.add(`${row}:${column + offset}`);
  }
}

function pushOutput(state: RenderState, limits: Required<CustomSurfaceLimits>, next: number): void {
  if (next > limits.maxOutputSpans) limit("custom surface output spans", next);
  state.outputSpans = next;
}

function accessibleText(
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

function fallbackSnapshot(
  protocol: string,
  alt: string,
  options:
    | CustomSurfaceRenderOptions
    | Readonly<{
        readonly clip: CustomSurfaceRect;
        readonly columns: number;
        readonly origin: CustomSurfacePoint;
        readonly profile: UnicodeProfileId;
        readonly rows: number;
      }>,
  limits: Required<CustomSurfaceLimits>,
  reason: "disposed" | "explicit",
): ContractResult<CustomSurfaceSnapshot> {
  try {
    const normalized: NormalizedRenderOptions = isNormalizedRenderOptions(options)
      ? options
      : normalizeRenderOptions(options, limits);
    const snapshot = Object.freeze({
      accessibleText: customSurfaceFallbackText(protocol, alt),
      alt,
      cells: Object.freeze([]),
      clipped: false,
      clip: normalized.clip,
      columns: normalized.columns,
      fallbackReason: reason,
      kind: "custom-surface",
      malformedTextClusters: 0,
      origin: normalized.origin,
      protocol,
      rows: normalized.rows,
      runs: Object.freeze([]),
      status: "fallback",
    });
    return contractSuccess(brandCustomSurfaceSnapshot(snapshot));
  } catch (cause: unknown) {
    return customSurfaceFailure(cause);
  }
}

function isNormalizedRenderOptions(
  options: CustomSurfaceRenderOptions | NormalizedRenderOptions,
): options is NormalizedRenderOptions {
  return (
    "clip" in options &&
    "origin" in options &&
    "profile" in options &&
    options.clip !== undefined &&
    options.origin !== undefined &&
    options.profile !== undefined
  );
}
