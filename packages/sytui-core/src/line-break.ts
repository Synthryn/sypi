import {
  EAST_ASIAN_WIDTH_RANGES,
  EMOJI_RANGES,
  GRAPHEME_BREAK_RANGES,
  INDIC_CONJUNCT_BREAK_RANGES,
  LINE_BREAK_RANGES,
} from "./unicode-data.ts";

const MAX_TEXT_UNITS = 1_000_000;
const MAX_COLUMNS = 32_768;

type DataRange = readonly [number, number, string];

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

/** Classes emitted by Unicode LineBreak.txt in Unicode 17. */
export type LineBreakClass =
  | "AI"
  | "AL"
  | "AP"
  | "AS"
  | "B2"
  | "BA"
  | "BB"
  | "BK"
  | "CB"
  | "CJ"
  | "CL"
  | "CM"
  | "CP"
  | "CR"
  | "EB"
  | "EM"
  | "EX"
  | "GL"
  | "H2"
  | "H3"
  | "HL"
  | "HY"
  | "ID"
  | "IN"
  | "IS"
  | "JL"
  | "JT"
  | "JV"
  | "LF"
  | "NL"
  | "NS"
  | "NU"
  | "OP"
  | "PO"
  | "PR"
  | "QU"
  | "RI"
  | "SA"
  | "SG"
  | "SP"
  | "SY"
  | "VF"
  | "VI"
  | "WJ"
  | "XX"
  | "ZW"
  | "ZWJ";

export type LineBreakOpportunity = "prohibited" | "allowed" | "mandatory";

export interface LineBreakProfile {
  readonly id: "sytui-line-break-terminal-subset-v1";
  readonly unicodeVersion: "17.0.0";
  readonly ruleRevision: "55";
  readonly conformance: "terminal-subset";
  readonly officialFixture: "not-bundled";
  readonly scope: readonly string[];
}

/** Explicitly identifies the supported terminal-focused UAX #14 subset. */
export const LINE_BREAK_PROFILE: LineBreakProfile = Object.freeze({
  id: "sytui-line-break-terminal-subset-v1",
  unicodeVersion: "17.0.0",
  ruleRevision: "55",
  conformance: "terminal-subset",
  officialFixture: "not-bundled",
  scope: Object.freeze([
    "grapheme-safe-boundaries",
    "mandatory-breaks",
    "space-and-punctuation-opportunities",
    "cjk-and-emoji-opportunities",
    "deterministic-terminal-wrapping",
  ]),
});

export interface LineBreakRequest {
  readonly text: string;
  /** Ambiguous East Asian characters occupy one or two terminal cells. */
  readonly ambiguousWidth?: 1 | 2;
}

export interface LineBreakCluster {
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly lineBreakClass: LineBreakClass;
}

/** A boundary always falls between complete grapheme clusters. */
export interface LineBreakBoundary {
  readonly offset: number;
  readonly kind: LineBreakOpportunity;
  readonly leftClusterIndex: number | null;
  readonly rightClusterIndex: number | null;
  readonly leftClass: LineBreakClass | null;
  readonly rightClass: LineBreakClass | null;
}

export interface LineBreakAnalysis {
  readonly profile: LineBreakProfile;
  readonly clusters: readonly LineBreakCluster[];
  readonly boundaries: readonly LineBreakBoundary[];
}

export interface LineWrapRequest extends LineBreakRequest {
  readonly columns: number;
}

export interface WrappedLine {
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly hardBreak: boolean;
  readonly overflow: boolean;
}

/**
 * Applies the deterministic, terminal-relevant subset of UAX #14.
 *
 * It reports every boundary between grapheme clusters, so callers can choose
 * their own layout policy without splitting a combining sequence, flag, or
 * ZWJ emoji. Hard line terminators are marked mandatory; spaces and common
 * punctuation are marked as opportunities.
 *
 * This is intentionally a terminal-focused subset, not a full UAX #14
 * conformance claim. The Unicode LineBreakTest corpus is not bundled yet;
 * unsupported class combinations fail closed as prohibited boundaries.
 */
export function analyzeLineBreaks(input: string | LineBreakRequest): LineBreakAnalysis {
  const request = typeof input === "string" ? { text: input } : input;
  validateText(request.text);
  const ambiguousWidth = request.ambiguousWidth ?? 1;
  const clusters = buildClusters(request.text, ambiguousWidth);
  const boundaries: LineBreakBoundary[] = [];
  for (let index = 0; index < clusters.length - 1; index += 1) {
    const left = clusters[index];
    const right = clusters[index + 1];
    if (left === undefined || right === undefined) continue;
    const kind = classifyBoundary(clusters, index);
    boundaries.push(
      Object.freeze({
        offset: left.sourceEnd,
        kind,
        leftClusterIndex: index,
        rightClusterIndex: index + 1,
        leftClass: left.lineBreakClass,
        rightClass: right.lineBreakClass,
      }),
    );
  }
  const last = clusters[clusters.length - 1];
  if (last !== undefined) {
    boundaries.push(
      Object.freeze({
        offset: last.sourceEnd,
        kind: "mandatory",
        leftClusterIndex: clusters.length - 1,
        rightClusterIndex: null,
        leftClass: last.lineBreakClass,
        rightClass: null,
      }),
    );
  }
  return Object.freeze({
    profile: LINE_BREAK_PROFILE,
    clusters: Object.freeze(clusters),
    boundaries: Object.freeze(boundaries),
  });
}

/**
 * Greedily wraps text at the last fitting UAX #14 opportunity. A long word is
 * split only at grapheme boundaries when no opportunity fits the viewport.
 */
export function wrapLineBreaks(request: LineWrapRequest): readonly WrappedLine[] {
  validateText(request.text);
  validateColumns(request.columns);
  const analysis = analyzeLineBreaks(request);
  const clusters = analysis.clusters;
  if (clusters.length === 0) return Object.freeze([]);

  const boundaryKinds = new Map<number, LineBreakOpportunity>();
  for (const boundary of analysis.boundaries) {
    if (boundary.rightClusterIndex !== null && boundary.leftClusterIndex !== null) {
      boundaryKinds.set(boundary.leftClusterIndex, boundary.kind);
    }
  }

  const lines: WrappedLine[] = [];
  let cursor = 0;
  let lineStart = 0;
  let width = 0;
  let lastAllowed = -1;
  let widthAtLastAllowed = 0;

  while (cursor < clusters.length) {
    const cluster = clusters[cursor];
    if (cluster === undefined) break;
    if (isMandatoryCluster(cluster)) {
      appendLine(lines, clusters, lineStart, cursor, width, true, false);
      cursor += 1;
      lineStart = cursor;
      width = 0;
      lastAllowed = -1;
      widthAtLastAllowed = 0;
      continue;
    }

    const nextWidth = width + cluster.width;
    if (nextWidth > request.columns && lineStart < cursor) {
      if (lastAllowed >= lineStart) {
        appendLine(
          lines,
          clusters,
          lineStart,
          lastAllowed + 1,
          widthAtLastAllowed,
          false,
          widthAtLastAllowed > request.columns,
        );
        cursor = lastAllowed + 1;
      } else {
        appendLine(lines, clusters, lineStart, cursor, width, false, width > request.columns);
      }
      lineStart = cursor;
      width = 0;
      lastAllowed = -1;
      widthAtLastAllowed = 0;
      continue;
    }

    width = nextWidth;
    const kind = boundaryKinds.get(cursor);
    if (kind === "allowed") {
      lastAllowed = cursor;
      widthAtLastAllowed = width;
    } else if (kind === "mandatory") {
      appendLine(lines, clusters, lineStart, cursor + 1, width, true, false);
      cursor += 1;
      lineStart = cursor;
      width = 0;
      lastAllowed = -1;
      widthAtLastAllowed = 0;
      continue;
    }
    cursor += 1;
  }

  if (lineStart < clusters.length) {
    appendLine(lines, clusters, lineStart, clusters.length, width, false, width > request.columns);
  } else if (clusters.length > 0 && isMandatoryCluster(clusters[clusters.length - 1])) {
    appendLine(lines, clusters, clusters.length, clusters.length, 0, false, false);
  }
  return Object.freeze(lines);
}

function appendLine(
  lines: WrappedLine[],
  clusters: readonly LineBreakCluster[],
  start: number,
  end: number,
  width: number,
  hardBreak: boolean,
  overflow: boolean,
): void {
  const first = clusters[start];
  const last = end > start ? clusters[end - 1] : undefined;
  const sourceStart = first?.sourceStart ?? last?.sourceEnd ?? clusters[start - 1]?.sourceEnd ?? 0;
  const sourceEnd = last?.sourceEnd ?? sourceStart;
  lines.push(
    Object.freeze({
      text: clusters
        .slice(start, end)
        .map((cluster) => cluster.text)
        .join(""),
      sourceStart,
      sourceEnd,
      width,
      hardBreak,
      overflow,
    }),
  );
}

function classifyBoundary(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
): LineBreakOpportunity {
  const left = clusters[leftIndex];
  const right = clusters[leftIndex + 1];
  if (left === undefined || right === undefined) return "prohibited";

  const previous = normalizeClass(left.lineBreakClass);
  const next = normalizeClass(right.lineBreakClass);
  if (previous === "CR" && next === "LF") return "prohibited";
  if (isMandatoryClass(previous)) return "mandatory";
  if (isMandatoryClass(next)) return "prohibited";

  // LB7, LB11, and LB12 keep glue/word joiners and spaces on their side.
  if (next === "SP" || previous === "WJ" || next === "WJ") return "prohibited";
  if (previous === "GL" || next === "GL") return "prohibited";
  if (previous === "ZW") return "allowed";
  if (previous === "CB" || next === "CB") return "allowed";
  if (previous === "RI" && next === "RI") {
    return regionalIndicatorCount(clusters, leftIndex) % 2 === 0 ? "allowed" : "prohibited";
  }

  // Break-before and break-after punctuation classes.
  if (previous === "OP" || previous === "QU") return "prohibited";
  if (["BA", "HY", "IN", "NS", "QU"].includes(next)) return "prohibited";
  if (["CL", "CP", "EX", "IS", "SY", "NS"].includes(next)) return "prohibited";
  if (["BA", "BB", "HY"].includes(previous)) return "allowed";
  if (next === "BB") return "allowed";
  if (previous === "B2" && next === "B2") return "prohibited";
  if (["CL", "CP", "EX", "IS", "SY", "B2"].includes(previous)) return "allowed";

  // Numeric expressions and ordinary words are kept together.
  if (isNumeric(previous) && isNumeric(next)) return "prohibited";
  if (previous === "IS" && isNumeric(next)) return "prohibited";
  if (isNumeric(previous) && ["PR", "PO"].includes(next)) return "prohibited";
  if (["PR", "PO"].includes(previous) && isNumeric(next)) return "prohibited";
  if (isWord(previous) && (isWord(next) || isNumeric(next))) return "prohibited";
  if (isNumeric(previous) && isWord(next)) return "prohibited";

  // CJK ideographs and emoji have a break opportunity between graphemes.
  if (isIdeographic(previous) && isIdeographic(next)) return "allowed";
  if (isIdeographic(previous) || isIdeographic(next)) return "allowed";

  // A hyphen/space/punctuation opportunity is useful even when its data class
  // is not one of the common break-after classes above.
  if (previous === "SP" || ["BA", "BB", "B2", "HY", "ZW"].includes(previous)) {
    return "allowed";
  }
  return "prohibited";
}

function regionalIndicatorCount(clusters: readonly LineBreakCluster[], leftIndex: number): number {
  let count = 0;
  for (let index = leftIndex; index >= 0; index -= 1) {
    if (clusters[index]?.lineBreakClass !== "RI") break;
    count += Array.from(clusters[index]?.text ?? "").filter(
      (value) => lineBreakClass(value.codePointAt(0) ?? 0) === "RI",
    ).length;
  }
  return count;
}

function buildClusters(text: string, ambiguousWidth: 1 | 2): LineBreakCluster[] {
  const units: Unit[] = [];
  let sourceStart = 0;
  for (const value of text) {
    units.push(
      Object.freeze({
        value,
        codePoint: value.codePointAt(0) ?? 0xfffd,
        sourceStart,
        sourceEnd: sourceStart + value.length,
      }),
    );
    sourceStart += value.length;
  }
  const clusters: LineBreakCluster[] = [];
  let start = 0;
  for (let index = 1; index < units.length; index += 1) {
    if (shouldBreakGrapheme(units, index)) {
      clusters.push(buildCluster(units.slice(start, index), ambiguousWidth));
      start = index;
    }
  }
  if (start < units.length) clusters.push(buildCluster(units.slice(start), ambiguousWidth));
  return clusters;
}

interface Unit {
  readonly value: string;
  readonly codePoint: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

function shouldBreakGrapheme(units: readonly Unit[], index: number): boolean {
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
    let count = 0;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (graphemeClass(units[cursor]?.codePoint ?? 0) !== "Regional_Indicator") break;
      count += 1;
    }
    return count % 2 === 0;
  }
  if (incbClass(current.codePoint) === "Consonant" && indicConjunctContinues(units, index)) {
    return false;
  }
  if (hasExtendedPictographic(current.codePoint) && left === "ZWJ") {
    let cursor = index - 2;
    while (cursor >= 0 && graphemeClass(units[cursor]?.codePoint ?? 0) === "Extend") cursor -= 1;
    if (cursor >= 0 && hasExtendedPictographic(units[cursor]?.codePoint ?? 0)) return false;
  }
  return true;
}

function indicConjunctContinues(units: readonly Unit[], index: number): boolean {
  let cursor = index - 1;
  while (cursor >= 0 && incbClass(units[cursor]?.codePoint ?? 0) === "Extend") cursor -= 1;
  if (cursor < 0 || incbClass(units[cursor]?.codePoint ?? 0) !== "Linker") return false;
  cursor -= 1;
  while (
    cursor >= 0 &&
    (incbClass(units[cursor]?.codePoint ?? 0) === "Extend" ||
      incbClass(units[cursor]?.codePoint ?? 0) === "Linker")
  ) {
    cursor -= 1;
  }
  return cursor >= 0 && incbClass(units[cursor]?.codePoint ?? 0) === "Consonant";
}

function buildCluster(units: readonly Unit[], ambiguousWidth: 1 | 2): LineBreakCluster {
  const first = units[0];
  const last = units[units.length - 1];
  if (first === undefined || last === undefined) throw new Error("line-break cluster is empty");
  const codePoints = units.map((unit) => unit.codePoint);
  return Object.freeze({
    text: units.map((unit) => unit.value).join(""),
    sourceStart: first.sourceStart,
    sourceEnd: last.sourceEnd,
    width: clusterWidth(codePoints, ambiguousWidth),
    lineBreakClass: lineBreakClass(first.codePoint),
  });
}

function clusterWidth(codePoints: readonly number[], ambiguousWidth: 1 | 2): number {
  if (codePoints.length === 0) return 0;
  if (codePoints.some((codePoint) => isHardBreakCodePoint(codePoint))) return 0;
  let width = 1;
  for (const codePoint of codePoints) {
    const eastAsianWidth = rangeValue(EAST_ASIAN_WIDTH_RANGES, codePoint);
    if (eastAsianWidth === "W" || eastAsianWidth === "F") width = 2;
    else if (eastAsianWidth === "A") width = Math.max(width, ambiguousWidth);
  }
  if (
    codePoints.some((codePoint) =>
      hasDataProperty(EMOJI_RANGES, codePoint, "Emoji_Presentation"),
    ) ||
    codePoints.filter((codePoint) => lineBreakClass(codePoint) === "RI").length >= 2 ||
    (codePoints.length > 1 && codePoints.some((codePoint) => hasExtendedPictographic(codePoint)))
  ) {
    width = 2;
  }
  if (
    codePoints.every((codePoint) =>
      ["Extend", "ZWJ", "SpacingMark"].includes(graphemeClass(codePoint)),
    )
  ) {
    return 1;
  }
  return width;
}

function isHardBreakCodePoint(codePoint: number): boolean {
  const value = lineBreakClass(codePoint);
  return value === "BK" || value === "CR" || value === "LF" || value === "NL";
}

function isMandatoryCluster(cluster: LineBreakCluster): boolean {
  return isMandatoryClass(normalizeClass(cluster.lineBreakClass));
}

function isMandatoryClass(value: LineBreakClass): boolean {
  return value === "BK" || value === "CR" || value === "LF" || value === "NL";
}

function normalizeClass(value: LineBreakClass): LineBreakClass {
  if (["AI", "CJ", "CM", "SA", "SG", "XX"].includes(value)) return "AL";
  if (value === "ZWJ") return "WJ";
  if (value === "EB" || value === "EM") return "ID";
  return value;
}

function isNumeric(value: LineBreakClass): boolean {
  return value === "NU";
}

function isWord(value: LineBreakClass): boolean {
  return value === "AL" || value === "HL";
}

function isIdeographic(value: LineBreakClass): boolean {
  return value === "ID" || value === "EB" || value === "EM";
}

function lineBreakClass(codePoint: number): LineBreakClass {
  const value = rangeValue(LINE_BREAK_RANGES, codePoint) ?? "XX";
  return isLineBreakClass(value) ? value : "XX";
}

const LINE_BREAK_CLASSES = new Set([
  "AI",
  "AL",
  "AP",
  "AS",
  "B2",
  "BA",
  "BB",
  "BK",
  "CB",
  "CJ",
  "CL",
  "CM",
  "CP",
  "CR",
  "EB",
  "EM",
  "EX",
  "GL",
  "H2",
  "H3",
  "HL",
  "HY",
  "ID",
  "IN",
  "IS",
  "JL",
  "JT",
  "JV",
  "LF",
  "NL",
  "NS",
  "NU",
  "OP",
  "PO",
  "PR",
  "QU",
  "RI",
  "SA",
  "SG",
  "SP",
  "SY",
  "VF",
  "VI",
  "WJ",
  "XX",
  "ZW",
  "ZWJ",
]);

function isLineBreakClass(value: string): value is LineBreakClass {
  return LINE_BREAK_CLASSES.has(value);
}

function graphemeClass(codePoint: number): GraphemeClass {
  const value = rangeValue(GRAPHEME_BREAK_RANGES, codePoint);
  switch (value) {
    case "CR":
    case "LF":
    case "Control":
    case "Extend":
    case "ZWJ":
    case "Regional_Indicator":
    case "Prepend":
    case "SpacingMark":
    case "L":
    case "V":
    case "T":
    case "LV":
    case "LVT":
      return value;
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

function validateText(text: string): void {
  if (typeof text !== "string") throw new TypeError("line-break text must be a string");
  if (text.length > MAX_TEXT_UNITS)
    throw new RangeError("line-break text exceeds 1000000 UTF-16 units");
}

function validateColumns(columns: number): void {
  if (!Number.isSafeInteger(columns) || columns < 1 || columns > MAX_COLUMNS) {
    throw new RangeError("line-break columns must be a positive safe integer no larger than 32768");
  }
}
