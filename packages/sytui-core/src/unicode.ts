import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
  type ContractResult,
} from "@sytui/spec";

import {
  EAST_ASIAN_WIDTH_RANGES,
  EMOJI_RANGES,
  GRAPHEME_BREAK_RANGES,
  INDIC_CONJUNCT_BREAK_RANGES,
  LINE_BREAK_RANGES,
  UNICODE_SOURCE_HASHES,
} from "./unicode-data.ts";
import { analyzeLineBreaks, type LineBreakOpportunity } from "./line-break.ts";

const MAX_TEXT_UNITS = 1_000_000;
const MAX_DIMENSION = 32_768;
const MAX_OWNER_ID = 128;
const TAB_SIZE = 4;

export type UnicodeProfileId = "sytui-unicode-17-narrow-v1" | "sytui-unicode-17-cjk-wide-v1";

export interface UnicodeProfile {
  readonly id: UnicodeProfileId;
  readonly unicodeVersion: "17.0.0";
  readonly graphemeRevision: "47";
  readonly lineBreakRevision: "55";
  readonly eastAsianWidthRevision: "44";
  readonly ambiguousWidth: 1 | 2;
  readonly tabSize: 4;
  readonly sourceHashes: Readonly<Record<string, string>>;
  readonly hash: string;
}

export type UnicodeTextInput = string | Uint8Array;

export interface UnicodeSegmentRequest {
  readonly text: UnicodeTextInput;
  readonly profile?: UnicodeProfileId;
  readonly initialColumn?: number;
}

export interface UnicodeRenderRequest extends UnicodeSegmentRequest {
  readonly columns: number;
  readonly rows: number;
  readonly wrap?: boolean;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export type UnicodeDiagnosticCode =
  | "SYTUI_UNICODE_MALFORMED_INPUT"
  | "SYTUI_UNICODE_CLUSTER_TOO_WIDE";

export interface UnicodeDiagnostic {
  readonly code: UnicodeDiagnosticCode;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly count: number;
  readonly message: string;
}

export type UnicodeClusterKind = "text" | "tab" | "hard-break" | "control" | "replacement";

export interface UnicodeCluster {
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly kind: UnicodeClusterKind;
  readonly lineBreakClass: string;
}

export interface UnicodeSegmentation {
  readonly profile: UnicodeProfile;
  readonly clusters: readonly UnicodeCluster[];
  readonly diagnostics: readonly UnicodeDiagnostic[];
  readonly sourceLength: number;
  readonly totalWidth: number;
  readonly maxLineWidth: number;
  readonly semanticHash: string;
}

export interface UnicodeSpan {
  readonly id: string;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

export type UnicodeCell =
  | Readonly<{
      readonly row: number;
      readonly column: number;
      readonly kind: "head";
      readonly spanId: string;
    }>
  | Readonly<{
      readonly row: number;
      readonly column: number;
      readonly kind: "continuation";
      readonly spanId: string;
      readonly headOffset: number;
    }>;

export interface UnicodeRenderResult extends UnicodeSegmentation {
  readonly columns: number;
  readonly rows: number;
  readonly usedRows: number;
  readonly spans: readonly UnicodeSpan[];
  readonly cells: readonly UnicodeCell[];
}

type GraphemeClass =
  | "CR"
  | "LF"
  | "Control"
  | "Extend"
  | "ZWJ"
  | "Regional_Indicator"
  | "Prepend"
  | "SpacingMark"
  | "L"
  | "V"
  | "T"
  | "LV"
  | "LVT"
  | "Other";

type IncbClass = "Consonant" | "Extend" | "Linker" | undefined;
type DataRange = readonly [number, number, string];

interface DecodedUnit {
  readonly codePoint: number;
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly replacement: boolean;
}

interface RawCluster {
  readonly units: readonly DecodedUnit[];
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly kind: UnicodeClusterKind;
  readonly lineBreakClass: string;
}

interface DecodeResult {
  readonly units: readonly DecodedUnit[];
  readonly sourceLength: number;
  readonly malformed: readonly { readonly start: number; readonly end: number }[];
}

type UnicodeFailureCode =
  | "SYTUI_UNICODE_INVALID_INPUT"
  | "SYTUI_UNICODE_LIMIT_EXCEEDED"
  | "SYTUI_UNICODE_UNSAFE_NUMBER";

class UnicodeInputError extends Error {
  readonly code: UnicodeFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: UnicodeFailureCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "UnicodeInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

const PROFILE_BASES = {
  "sytui-unicode-17-narrow-v1": {
    id: "sytui-unicode-17-narrow-v1",
    unicodeVersion: "17.0.0",
    graphemeRevision: "47",
    lineBreakRevision: "55",
    eastAsianWidthRevision: "44",
    ambiguousWidth: 1,
    tabSize: TAB_SIZE,
    sourceHashes: UNICODE_SOURCE_HASHES,
  },
  "sytui-unicode-17-cjk-wide-v1": {
    id: "sytui-unicode-17-cjk-wide-v1",
    unicodeVersion: "17.0.0",
    graphemeRevision: "47",
    lineBreakRevision: "55",
    eastAsianWidthRevision: "44",
    ambiguousWidth: 2,
    tabSize: TAB_SIZE,
    sourceHashes: UNICODE_SOURCE_HASHES,
  },
} as const;

function createProfile(base: (typeof PROFILE_BASES)[UnicodeProfileId]): UnicodeProfile {
  const canonical = JSON.stringify(base);
  return Object.freeze({ ...base, hash: sha256Text(canonical) });
}

const PROFILE_VALUES: Record<UnicodeProfileId, UnicodeProfile> = {
  "sytui-unicode-17-narrow-v1": createProfile(PROFILE_BASES["sytui-unicode-17-narrow-v1"]),
  "sytui-unicode-17-cjk-wide-v1": createProfile(PROFILE_BASES["sytui-unicode-17-cjk-wide-v1"]),
};

export const UNICODE_PROFILES: Readonly<Record<UnicodeProfileId, UnicodeProfile>> =
  Object.freeze(PROFILE_VALUES);

export function getUnicodeProfile(
  id: UnicodeProfileId = "sytui-unicode-17-narrow-v1",
): UnicodeProfile {
  const profile = UNICODE_PROFILES[id];
  if (profile === undefined) throw new RangeError(`unknown Unicode profile: ${id}`);
  return profile;
}

export function segmentUnicode(
  request: UnicodeSegmentRequest,
): ContractResult<UnicodeSegmentation> {
  try {
    const profile = getProfileOrThrow(request.profile);
    validateSegmentRequest(request);
    const decoded = decodeInput(request.text);
    const rawClusters = buildRawClusters(decoded.units, profile);
    const initialColumn = request.initialColumn ?? 0;
    const clusters = materializeClusters(rawClusters, profile, initialColumn);
    const diagnostics = malformedDiagnostics(decoded.malformed);
    return contractSuccess(buildSegmentation(profile, clusters, diagnostics, decoded.sourceLength));
  } catch (cause: unknown) {
    return unicodeFailure(cause);
  }
}

export function renderUnicode(request: UnicodeRenderRequest): ContractResult<UnicodeRenderResult> {
  try {
    const profile = getProfileOrThrow(request.profile);
    validateRenderRequest(request);
    const decoded = decodeInput(request.text);
    const rawClusters = buildRawClusters(decoded.units, profile);
    const diagnostics = malformedDiagnostics(decoded.malformed);
    const rendered = renderClusters(
      rawClusters,
      profile,
      request,
      diagnostics,
      decoded.sourceLength,
    );
    return contractSuccess(rendered);
  } catch (cause: unknown) {
    return unicodeFailure(cause);
  }
}

function getProfileOrThrow(id: UnicodeProfileId | undefined): UnicodeProfile {
  return getUnicodeProfile(id ?? "sytui-unicode-17-narrow-v1");
}

function validateSegmentRequest(request: UnicodeSegmentRequest): void {
  validateTextInput(request.text);
  validateDimension(request.initialColumn ?? 0, "initial column");
}

function validateRenderRequest(request: UnicodeRenderRequest): void {
  validateTextInput(request.text);
  validateDimension(request.columns, "columns");
  validateDimension(request.rows, "rows");
  validateDimension(request.initialColumn ?? 0, "initial column");
  if ((request.initialColumn ?? 0) > request.columns) {
    invalid("an initial column within the viewport", String(request.initialColumn));
  }
  const semanticOwner = request.semanticOwner ?? "0";
  if (semanticOwner.length === 0 || semanticOwner.length > MAX_OWNER_ID) {
    invalid("a semantic owner ID between 1 and 128 characters", semanticOwner);
  }
  if (request.hitOwner !== undefined && request.hitOwner !== null) {
    if (request.hitOwner.length === 0 || request.hitOwner.length > MAX_OWNER_ID) {
      invalid("a hit owner ID between 1 and 128 characters", request.hitOwner);
    }
  }
}

function validateTextInput(input: UnicodeTextInput): void {
  if (!(typeof input === "string" || input instanceof Uint8Array)) {
    invalid("a string or Uint8Array text input", typeof input);
  }
  if (input.length > MAX_TEXT_UNITS) limit("text units", input.length);
}

function validateDimension(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION) limit(label, value);
}

function invalid(expected: string, received: string): never {
  throw new UnicodeInputError(
    "SYTUI_UNICODE_INVALID_INPUT",
    expected,
    received,
    "send a bounded Unicode value with the documented profile and viewport fields",
  );
}

function limit(label: string, received: number): never {
  throw new UnicodeInputError(
    "SYTUI_UNICODE_LIMIT_EXCEEDED",
    `${label} within the Unicode transaction limit`,
    `${label}=${String(received)}`,
    "reduce the text or viewport dimensions and retry",
  );
}

function unsafe(label: string, received: number): never {
  throw new UnicodeInputError(
    "SYTUI_UNICODE_UNSAFE_NUMBER",
    `${label} as a non-negative safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded terminal cell measurement",
  );
}

function unicodeFailure(cause: unknown): ContractResult<never> {
  if (cause instanceof UnicodeInputError) {
    return contractFailure({
      code: unicodeContractCode(cause.code),
      class: cause.code === "SYTUI_UNICODE_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
      operation: "boundary.parse",
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
    });
  }
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a valid Unicode transaction"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the Unicode input and retry",
    context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
  });
}

function unicodeContractCode(
  code: UnicodeFailureCode,
):
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER" {
  switch (code) {
    case "SYTUI_UNICODE_INVALID_INPUT":
      return "SYTUI_BOUNDARY_INVALID_UNICODE";
    case "SYTUI_UNICODE_LIMIT_EXCEEDED":
      return "SYTUI_BOUNDARY_LIMIT_EXCEEDED";
    case "SYTUI_UNICODE_UNSAFE_NUMBER":
      return "SYTUI_BOUNDARY_UNSAFE_NUMBER";
  }
}

function decodeInput(input: UnicodeTextInput): DecodeResult {
  return input instanceof Uint8Array ? decodeUtf8(input) : decodeString(input);
}

function decodeString(input: string): DecodeResult {
  const units: DecodedUnit[] = [];
  const malformed: { start: number; end: number }[] = [];
  for (let index = 0; index < input.length;) {
    const start = index;
    const first = input.charCodeAt(index);
    if (first >= 0xd800 && first <= 0xdbff) {
      const next = input.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const codePoint = 0x10000 + ((first - 0xd800) << 10) + (next - 0xdc00);
        units.push({
          codePoint,
          text: String.fromCodePoint(codePoint),
          sourceStart: start,
          sourceEnd: index + 2,
          replacement: false,
        });
        index += 2;
        continue;
      }
    }
    if (first >= 0xd800 && first <= 0xdfff) {
      units.push({
        codePoint: 0xfffd,
        text: "�",
        sourceStart: start,
        sourceEnd: index + 1,
        replacement: true,
      });
      malformed.push({ start, end: index + 1 });
      index += 1;
      continue;
    }
    units.push({
      codePoint: first,
      text: String.fromCodePoint(first),
      sourceStart: start,
      sourceEnd: index + 1,
      replacement: false,
    });
    index += 1;
  }
  return { units, sourceLength: input.length, malformed };
}

function decodeUtf8(input: Uint8Array): DecodeResult {
  const units: DecodedUnit[] = [];
  const malformed: { start: number; end: number }[] = [];
  for (let index = 0; index < input.length;) {
    const start = index;
    const first = input[index];
    if (first <= 0x7f) {
      units.push({
        codePoint: first,
        text: String.fromCodePoint(first),
        sourceStart: start,
        sourceEnd: index + 1,
        replacement: false,
      });
      index += 1;
      continue;
    }
    const length = utf8Length(first);
    if (length === 0 || index + length > input.length) {
      units.push(replacementUnit(start, index + 1));
      malformed.push({ start, end: index + 1 });
      index += 1;
      continue;
    }
    let codePoint = first & ((1 << (8 - length - 1)) - 1);
    let valid = true;
    for (let offset = 1; offset < length; offset += 1) {
      const byte = input[index + offset];
      if ((byte & 0xc0) !== 0x80) {
        valid = false;
        break;
      }
      codePoint = (codePoint << 6) | (byte & 0x3f);
    }
    if (
      !valid ||
      (length === 2 && codePoint < 0x80) ||
      (length === 3 && codePoint < 0x800) ||
      (length === 4 && codePoint < 0x10000) ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      units.push(replacementUnit(start, index + 1));
      malformed.push({ start, end: index + 1 });
      index += 1;
      continue;
    }
    units.push({
      codePoint,
      text: String.fromCodePoint(codePoint),
      sourceStart: start,
      sourceEnd: index + length,
      replacement: false,
    });
    index += length;
  }
  return { units, sourceLength: input.length, malformed };
}

function utf8Length(first: number): 0 | 2 | 3 | 4 {
  if (first >= 0xc2 && first <= 0xdf) return 2;
  if (first >= 0xe0 && first <= 0xef) return 3;
  if (first >= 0xf0 && first <= 0xf4) return 4;
  return 0;
}

function replacementUnit(start: number, end: number): DecodedUnit {
  return { codePoint: 0xfffd, text: "�", sourceStart: start, sourceEnd: end, replacement: true };
}

function buildRawClusters(
  units: readonly DecodedUnit[],
  profile: UnicodeProfile,
): readonly RawCluster[] {
  if (units.length === 0) return [];
  const clusters: RawCluster[] = [];
  let start = 0;
  for (let index = 1; index < units.length; index += 1) {
    if (shouldBreak(units, index)) {
      clusters.push(buildRawCluster(units.slice(start, index), profile));
      start = index;
    }
  }
  clusters.push(buildRawCluster(units.slice(start), profile));
  return clusters;
}

function shouldBreak(units: readonly DecodedUnit[], index: number): boolean {
  const previous = units[index - 1];
  const current = units[index];
  if (previous === undefined || current === undefined) return true;
  const left = graphemeClass(previous.codePoint);
  const right = graphemeClass(current.codePoint);
  if (left === "CR" && right === "LF") return false;
  if (left === "CR" || left === "LF" || left === "Control") return true;
  if (right === "CR" || right === "LF" || right === "Control") return true;
  if (left === "L" && (right === "L" || right === "V" || right === "LV" || right === "LVT")) {
    return false;
  }
  if ((left === "LV" || left === "V") && (right === "V" || right === "T")) return false;
  if ((left === "LVT" || left === "T") && right === "T") return false;
  if (right === "Extend" || right === "ZWJ" || right === "SpacingMark") return false;
  if (left === "Prepend") return false;
  if (right === "Regional_Indicator" && left === "Regional_Indicator") {
    return regionalIndicatorCount(units, index) % 2 === 0;
  }
  if (incbClass(current.codePoint) === "Consonant" && indicConjunctContinues(units, index))
    return false;
  if (hasExtendedPictographic(current.codePoint) && left === "ZWJ") {
    let cursor = index - 2;
    while (cursor >= 0 && graphemeClass(units[cursor].codePoint) === "Extend") cursor -= 1;
    if (cursor >= 0 && hasExtendedPictographic(units[cursor].codePoint)) return false;
  }
  return true;
}

function regionalIndicatorCount(units: readonly DecodedUnit[], index: number): number {
  let count = 0;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (graphemeClass(units[cursor].codePoint) !== "Regional_Indicator") break;
    count += 1;
  }
  return count;
}

function indicConjunctContinues(units: readonly DecodedUnit[], index: number): boolean {
  let cursor = index - 1;
  while (cursor >= 0 && incbClass(units[cursor].codePoint) === "Extend") cursor -= 1;
  if (cursor < 0 || incbClass(units[cursor].codePoint) !== "Linker") return false;
  cursor -= 1;
  while (
    cursor >= 0 &&
    (incbClass(units[cursor].codePoint) === "Extend" ||
      incbClass(units[cursor].codePoint) === "Linker")
  ) {
    cursor -= 1;
  }
  return cursor >= 0 && incbClass(units[cursor].codePoint) === "Consonant";
}

function buildRawCluster(units: readonly DecodedUnit[], profile: UnicodeProfile): RawCluster {
  const first = units[0];
  const last = units[units.length - 1];
  if (first === undefined || last === undefined) throw new Error("empty grapheme cluster");
  const codePoints = units.map((unit) => unit.codePoint);
  const firstClass = graphemeClass(first.codePoint);
  const lineBreak = lineBreakClass(first.codePoint);
  if (firstClass === "CR" || firstClass === "LF" || isMandatoryLineBreak(lineBreak)) {
    return {
      units,
      text: "",
      sourceStart: first.sourceStart,
      sourceEnd: last.sourceEnd,
      width: 0,
      kind: "hard-break",
      lineBreakClass: lineBreak,
    };
  }
  if (first.codePoint === 0x09) {
    return {
      units,
      text: "",
      sourceStart: first.sourceStart,
      sourceEnd: last.sourceEnd,
      width: 0,
      kind: "tab",
      lineBreakClass: lineBreak,
    };
  }
  if (firstClass === "Control") {
    return {
      units,
      text: escapeControl(first.codePoint),
      sourceStart: first.sourceStart,
      sourceEnd: last.sourceEnd,
      width: escapeControl(first.codePoint).length,
      kind: "control",
      lineBreakClass: lineBreak,
    };
  }
  return {
    units,
    text: units.map((unit) => unit.text).join(""),
    sourceStart: first.sourceStart,
    sourceEnd: last.sourceEnd,
    width: clusterWidth(codePoints, profile),
    kind: units.some((unit) => unit.replacement) ? "replacement" : "text",
    lineBreakClass: lineBreak,
  };
}

function isMandatoryLineBreak(value: string): boolean {
  return value === "BK" || value === "CR" || value === "LF" || value === "NL";
}

function materializeClusters(
  clusters: readonly RawCluster[],
  profile: UnicodeProfile,
  initialColumn: number,
): readonly UnicodeCluster[] {
  let column = initialColumn;
  const result: UnicodeCluster[] = [];
  for (const raw of clusters) {
    const cluster = materializeCluster(raw, profile, column);
    result.push(cluster);
    if (cluster.kind === "hard-break") column = 0;
    else column += cluster.width;
  }
  return result;
}

function materializeCluster(
  raw: RawCluster,
  profile: UnicodeProfile,
  column: number,
): UnicodeCluster {
  const base = {
    text: raw.text,
    sourceStart: raw.sourceStart,
    sourceEnd: raw.sourceEnd,
    width: raw.width,
    kind: raw.kind,
    lineBreakClass: raw.lineBreakClass,
  } as const;
  if (raw.kind !== "tab") return Object.freeze(base);
  const width = profile.tabSize - (column % profile.tabSize || 0);
  return Object.freeze({ ...base, text: " ".repeat(width), width });
}

function buildSegmentation(
  profile: UnicodeProfile,
  clusters: readonly UnicodeCluster[],
  diagnostics: readonly UnicodeDiagnostic[],
  sourceLength: number,
): UnicodeSegmentation {
  let totalWidth = 0;
  let lineWidth = 0;
  let maxLineWidth = 0;
  for (const cluster of clusters) {
    if (cluster.kind === "hard-break") {
      totalWidth += lineWidth;
      maxLineWidth = Math.max(maxLineWidth, lineWidth);
      lineWidth = 0;
    } else lineWidth += cluster.width;
  }
  totalWidth += lineWidth;
  maxLineWidth = Math.max(maxLineWidth, lineWidth);
  const value = {
    profile,
    clusters: Object.freeze([...clusters]),
    diagnostics: Object.freeze([...diagnostics]),
    sourceLength,
    totalWidth,
    maxLineWidth,
  };
  const semanticHash = sha256Text(JSON.stringify(value));
  return Object.freeze({ ...value, semanticHash });
}

function renderClusters(
  rawClusters: readonly RawCluster[],
  profile: UnicodeProfile,
  request: UnicodeRenderRequest,
  baseDiagnostics: readonly UnicodeDiagnostic[],
  sourceLength: number,
): UnicodeRenderResult {
  const columns = request.columns;
  const rows = request.rows;
  const wrap = request.wrap ?? true;
  const semanticOwner = request.semanticOwner ?? "0";
  const hitOwner = request.hitOwner ?? null;
  const spans: UnicodeSpan[] = [];
  const cells: UnicodeCell[] = [];
  const diagnostics = [...baseDiagnostics];
  let row = 0;
  let usedRows = 0;
  let spanIndex = 0;

  const lines = buildRenderLines(rawClusters, profile, request, wrap);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line === undefined) continue;
    if (row >= rows) break;
    let column = line.initialColumn;
    for (let index = line.start; index < line.end; index += 1) {
      const raw = rawClusters[index];
      if (raw === undefined || raw.kind === "hard-break") continue;
      let cluster = materializeCluster(raw, profile, column);
      if (cluster.width > columns) {
        if (columns === 0) continue;
        cluster = replacementCluster(raw);
        appendWidthDiagnostic(diagnostics, raw);
      }

      if (column + cluster.width > columns || cluster.width === 0) continue;

      const id = `${semanticOwner}:span-${spanIndex}`;
      spanIndex += 1;
      const span = Object.freeze({
        id,
        row,
        startColumn: column,
        width: cluster.width,
        text: cluster.text,
        semanticOwner,
        hitOwner,
        sourceStart: cluster.sourceStart,
        sourceEnd: cluster.sourceEnd,
      });
      spans.push(span);
      cells.push(Object.freeze({ row, column, kind: "head", spanId: id }));
      for (let headOffset = 1; headOffset < cluster.width; headOffset += 1) {
        cells.push(
          Object.freeze({
            row,
            column: column + headOffset,
            kind: "continuation",
            spanId: id,
            headOffset,
          }),
        );
      }
      usedRows = Math.max(usedRows, row + 1);
      column += cluster.width;
    }

    if (line.hardBreak) {
      usedRows = Math.max(usedRows, row + 1);
      row += 1;
    } else if (lineIndex < lines.length - 1) {
      row += 1;
    }
  }

  const segmentation = buildSegmentation(
    profile,
    materializeClusters(rawClusters, profile, request.initialColumn ?? 0),
    diagnostics,
    sourceLength,
  );
  const result = {
    ...segmentation,
    columns,
    rows,
    usedRows,
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
  };
  const semanticHash = sha256Text(
    JSON.stringify({
      profile: result.profile,
      clusters: result.clusters,
      diagnostics: result.diagnostics,
      sourceLength: result.sourceLength,
      totalWidth: result.totalWidth,
      maxLineWidth: result.maxLineWidth,
      columns,
      rows,
      usedRows,
      spans: result.spans,
      cells: result.cells,
    }),
  );
  return Object.freeze({ ...result, semanticHash });
}

interface RenderLine {
  readonly start: number;
  readonly end: number;
  readonly initialColumn: number;
  readonly hardBreak: boolean;
}

function buildRenderLines(
  rawClusters: readonly RawCluster[],
  profile: UnicodeProfile,
  request: UnicodeRenderRequest,
  wrap: boolean,
): readonly RenderLine[] {
  const initialColumn = request.initialColumn ?? 0;
  if (!wrap) return splitHardBreaks(rawClusters, initialColumn);
  const boundaryKinds = canonicalBoundaryKinds(rawClusters);
  const lines: RenderLine[] = [];
  let lineStart = 0;
  let cursor = 0;
  let lineWidth = 0;
  let lineInitialColumn = initialColumn;
  let lastAllowed = -1;

  while (cursor < rawClusters.length) {
    const raw = rawClusters[cursor];
    if (raw === undefined) break;
    if (raw.kind === "hard-break") {
      lines.push(
        Object.freeze({
          start: lineStart,
          end: cursor,
          initialColumn: lineInitialColumn,
          hardBreak: true,
        }),
      );
      cursor += 1;
      lineStart = cursor;
      lineWidth = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      continue;
    }

    const materialized = materializeCluster(raw, profile, lineInitialColumn + lineWidth);
    const measuredWidth =
      request.columns > 0 && materialized.width > request.columns ? 1 : materialized.width;
    const wouldOverflow =
      request.columns > 0 && lineInitialColumn + lineWidth + measuredWidth > request.columns;
    if (wouldOverflow && (lineWidth > 0 || lineInitialColumn > 0)) {
      if (lastAllowed >= lineStart) {
        lines.push(
          Object.freeze({
            start: lineStart,
            end: lastAllowed + 1,
            initialColumn: lineInitialColumn,
            hardBreak: false,
          }),
        );
        cursor = lastAllowed + 1;
      } else {
        lines.push(
          Object.freeze({
            start: lineStart,
            end: cursor,
            initialColumn: lineInitialColumn,
            hardBreak: false,
          }),
        );
      }
      lineStart = cursor;
      lineWidth = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      continue;
    }

    lineWidth += measuredWidth;
    const boundary = boundaryKinds.get(cursor);
    if (boundary === "allowed") lastAllowed = cursor;
    if (boundary === "mandatory") {
      lines.push(
        Object.freeze({
          start: lineStart,
          end: cursor + 1,
          initialColumn: lineInitialColumn,
          hardBreak: true,
        }),
      );
      cursor += 1;
      lineStart = cursor;
      lineWidth = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      continue;
    }
    cursor += 1;
  }

  if (lineStart < rawClusters.length) {
    lines.push(
      Object.freeze({
        start: lineStart,
        end: rawClusters.length,
        initialColumn: lineInitialColumn,
        hardBreak: false,
      }),
    );
  }
  return Object.freeze(lines);
}

function splitHardBreaks(
  rawClusters: readonly RawCluster[],
  initialColumn: number,
): readonly RenderLine[] {
  const lines: RenderLine[] = [];
  let start = 0;
  let lineInitialColumn = initialColumn;
  for (let index = 0; index < rawClusters.length; index += 1) {
    if (rawClusters[index]?.kind !== "hard-break") continue;
    lines.push(
      Object.freeze({
        start,
        end: index,
        initialColumn: lineInitialColumn,
        hardBreak: true,
      }),
    );
    start = index + 1;
    lineInitialColumn = 0;
  }
  if (start < rawClusters.length) {
    lines.push(
      Object.freeze({
        start,
        end: rawClusters.length,
        initialColumn: lineInitialColumn,
        hardBreak: false,
      }),
    );
  }
  return Object.freeze(lines);
}

function canonicalBoundaryKinds(
  rawClusters: readonly RawCluster[],
): ReadonlyMap<number, LineBreakOpportunity> {
  if (rawClusters.length === 0) return new Map();
  const canonicalText = rawClusters
    .flatMap((cluster) => cluster.units.map((unit) => unit.text))
    .join("");
  const analysis = analyzeLineBreaks(canonicalText);
  if (analysis.clusters.length !== rawClusters.length) {
    throw new Error("Unicode grapheme and line-break cluster counts diverged");
  }
  const kinds = new Map<number, LineBreakOpportunity>();
  for (const boundary of analysis.boundaries) {
    if (boundary.leftClusterIndex !== null && boundary.rightClusterIndex !== null) {
      kinds.set(boundary.leftClusterIndex, boundary.kind);
    }
  }
  return kinds;
}

function replacementCluster(raw: RawCluster): UnicodeCluster {
  return Object.freeze({
    text: "�",
    sourceStart: raw.sourceStart,
    sourceEnd: raw.sourceEnd,
    width: 1,
    kind: "replacement",
    lineBreakClass: raw.lineBreakClass,
  });
}

function appendWidthDiagnostic(diagnostics: UnicodeDiagnostic[], raw: RawCluster): void {
  if (diagnostics.some((diagnostic) => diagnostic.code === "SYTUI_UNICODE_CLUSTER_TOO_WIDE"))
    return;
  diagnostics.push(
    Object.freeze({
      code: "SYTUI_UNICODE_CLUSTER_TOO_WIDE",
      sourceStart: raw.sourceStart,
      sourceEnd: raw.sourceEnd,
      count: 1,
      message: "cluster exceeds the viewport and was replaced with U+FFFD",
    }),
  );
}

function malformedDiagnostics(
  ranges: readonly { readonly start: number; readonly end: number }[],
): readonly UnicodeDiagnostic[] {
  const first = ranges[0];
  if (first === undefined) return Object.freeze([]);
  return Object.freeze([
    Object.freeze({
      code: "SYTUI_UNICODE_MALFORMED_INPUT",
      sourceStart: first.start,
      sourceEnd: first.end,
      count: ranges.length,
      message: "malformed Unicode input was replaced with U+FFFD",
    }),
  ]);
}

function graphemeClass(codePoint: number): GraphemeClass {
  switch (rangeValue(GRAPHEME_BREAK_RANGES, codePoint)) {
    case "CR":
      return "CR";
    case "LF":
      return "LF";
    case "Control":
      return "Control";
    case "Extend":
      return "Extend";
    case "ZWJ":
      return "ZWJ";
    case "Regional_Indicator":
      return "Regional_Indicator";
    case "Prepend":
      return "Prepend";
    case "SpacingMark":
      return "SpacingMark";
    case "L":
      return "L";
    case "V":
      return "V";
    case "T":
      return "T";
    case "LV":
      return "LV";
    case "LVT":
      return "LVT";
    case undefined:
    default:
      return "Other";
  }
}

function incbClass(codePoint: number): IncbClass {
  const value = rangeValue(INDIC_CONJUNCT_BREAK_RANGES, codePoint);
  if (value === "Consonant" || value === "Extend" || value === "Linker") return value;
  return undefined;
}

function lineBreakClass(codePoint: number): string {
  return rangeValue(LINE_BREAK_RANGES, codePoint) ?? "XX";
}

function hasExtendedPictographic(codePoint: number): boolean {
  return hasDataProperty(EMOJI_RANGES, codePoint, "Extended_Pictographic");
}

function hasDataProperty(
  ranges: readonly DataRange[],
  codePoint: number,
  property: string,
): boolean {
  for (const [start, end, value] of ranges) {
    if (start > codePoint) break;
    if (codePoint <= end && value === property) return true;
  }
  return false;
}

function rangeValue(ranges: readonly DataRange[], codePoint: number): string | undefined {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const range = ranges[middle];
    if (range === undefined) break;
    if (codePoint < range[0]) high = middle - 1;
    else if (codePoint > range[1]) low = middle + 1;
    else return range[2];
  }
  return undefined;
}

function clusterWidth(codePoints: readonly number[], profile: UnicodeProfile): number {
  if (codePoints.length === 0) return 0;
  let width = 1;
  for (const codePoint of codePoints) {
    const eastAsianWidth = rangeValue(EAST_ASIAN_WIDTH_RANGES, codePoint);
    if (eastAsianWidth === "W" || eastAsianWidth === "F") width = 2;
    else if (eastAsianWidth === "A") width = Math.max(width, profile.ambiguousWidth);
  }

  const hasEmojiPresentation = codePoints.some((codePoint) =>
    hasDataProperty(EMOJI_RANGES, codePoint, "Emoji_Presentation"),
  );
  const hasExtendedPictographicValue = codePoints.some(hasExtendedPictographic);
  const regionalIndicatorCountValue = codePoints.filter(
    (codePoint) => graphemeClass(codePoint) === "Regional_Indicator",
  ).length;
  const hasEmojiModifier = codePoints.some((codePoint) =>
    hasDataProperty(EMOJI_RANGES, codePoint, "Emoji_Modifier"),
  );
  const hasKeycap = codePoints.includes(0x20e3) && codePoints.length > 1;
  if (
    hasEmojiPresentation ||
    hasEmojiModifier ||
    hasKeycap ||
    regionalIndicatorCountValue >= 2 ||
    (hasExtendedPictographicValue && codePoints.length > 1)
  ) {
    width = 2;
  }

  const marksOnly = codePoints.every((codePoint) => {
    const value = graphemeClass(codePoint);
    return value === "Extend" || value === "ZWJ" || value === "SpacingMark";
  });
  return marksOnly ? 1 : Math.max(1, width);
}

function escapeControl(codePoint: number): string {
  if (codePoint === 0x1b) return "\\x1B";
  return `\\u{${codePoint.toString(16).toUpperCase()}}`;
}
