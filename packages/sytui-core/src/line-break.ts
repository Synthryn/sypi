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
  | "AK"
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
  | "HH"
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
  readonly officialFixture: "bundled-bounded";
  readonly scope: readonly string[];
  readonly tailorings: readonly string[];
}

/** Explicitly identifies the supported terminal-focused UAX #14 subset. */
export const LINE_BREAK_PROFILE: LineBreakProfile = Object.freeze({
  id: "sytui-line-break-terminal-subset-v1",
  unicodeVersion: "17.0.0",
  ruleRevision: "55",
  conformance: "terminal-subset",
  officialFixture: "bundled-bounded",
  scope: Object.freeze([
    "grapheme-safe-boundaries",
    "mandatory-breaks",
    "space-and-punctuation-opportunities",
    "cjk-and-emoji-opportunities",
    "uax14-bounded-vectors",
    "deterministic-terminal-wrapping",
  ]),
  tailorings: Object.freeze(["break-after-infix-punctuation-for-narrow-viewports"]),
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
 * conformance claim. A bounded set of Unicode 17 LineBreakTest vectors covers
 * the supported terminal rules; dictionary and locale-specific tailoring stay
 * outside this deterministic core.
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

  const previous = effectiveClass(left);
  const next = effectiveClass(right);
  if (previous === "CR" && next === "LF") return "prohibited";
  if (isMandatoryClass(previous)) return "mandatory";
  if (isMandatoryClass(next)) return "prohibited";

  // LB9 keeps a combining mark attached to the preceding cluster. Grapheme
  // segmentation intentionally leaves controls and a few legacy marks as
  // separate clusters, so preserve the line-break rule explicitly here.
  if (
    (right.lineBreakClass === "CM" || right.lineBreakClass === "ZWJ") &&
    previous !== "ZW" &&
    previous !== "SP"
  ) {
    return "prohibited";
  }

  // LB7 and LB8: explicit spaces and zero-width controls take precedence over
  // all of the tailorable punctuation rules below.
  if (next === "SP" || next === "ZW") return "prohibited";
  if (previous === "ZWJ") return "prohibited";
  if (previous === "ZW" || isAfterZeroWidthSpace(clusters, leftIndex)) return "allowed";

  // LB11 and LB12/LB12a. A space or an explicit break-after class can escape
  // glue, while word joiner always wins on both sides.
  if (previous === "WJ" || next === "WJ") return "prohibited";
  if (previous === "GL") return "prohibited";
  if (next === "GL") {
    return ["SP", "BA", "HY", "HH"].includes(previous) ? "allowed" : "prohibited";
  }

  // LB13-LB17: punctuation rules that must run before the generic space rule.
  if (["CL", "CP", "EX", "SY"].includes(next)) return "prohibited";
  if (next === "IS") {
    return previous === "SP" &&
      clusters[leftIndex + 2] !== undefined &&
      effectiveClass(clusters[leftIndex + 2]) === "NU"
      ? "allowed"
      : "prohibited";
  }
  if (isAfterOpeningPunctuation(clusters, leftIndex)) return "prohibited";
  if (isBeforeNonstarter(clusters, leftIndex, next)) return "prohibited";
  if (isBetweenDoubleHyphen(clusters, leftIndex, previous, next)) return "prohibited";

  // LB19/LB19a also constrain a quote immediately following a space. Keep
  // this check before LB18 so a quote cannot inherit the ordinary space break.
  if (next === "QU" && isClosingQuotation(right)) return "prohibited";

  // LB18: every ordinary space is a legal break after the final space in a
  // run. Rules after LB18 can still constrain quotes and word-initial hyphens.
  if (previous === "SP") {
    return isAfterQuote(clusters, leftIndex, right) ? "prohibited" : "allowed";
  }

  // LB19/LB19a: retain ordinary quoted words, but permit East Asian text to
  // break around unresolved quotation marks.
  if (previous === "QU" && isOpeningQuotation(left)) return "prohibited";
  if (next === "QU" && !isEastAsianTextCluster(left) && !isOpeningQuotation(right)) {
    return "prohibited";
  }
  if (previous === "QU" && !isEastAsianTextCluster(right)) return "prohibited";

  // LB20 and LB20a.
  if (previous === "CB" || next === "CB") return "allowed";
  if (isWordInitialHyphen(clusters, leftIndex, previous, next)) return "prohibited";

  // LB21, LB21a, LB21b, and LB22.
  if (["BA", "HH", "HY", "NS"].includes(next) || previous === "BB") return "prohibited";
  if (isHebrewHyphenBoundary(clusters, leftIndex, previous, next)) return "prohibited";
  if (previous === "SY" && next === "HL") return "prohibited";
  if (next === "IN") return "prohibited";

  // LB23-LB25 keep ordinary alphanumerics and common numeric expressions
  // together. The look-through checks cover separators inside a number.
  if (isNumericBoundary(clusters, leftIndex, previous, next)) return "prohibited";

  // LB26-LB27: Korean syllable blocks behave as one ideograph for the
  // surrounding rules.
  if (isHangulBoundary(previous, next)) return "prohibited";
  if (isHangul(previous) && next === "PO") return "prohibited";
  if (previous === "PR" && isHangul(next)) return "prohibited";

  // LB28-LB30 and LB30a/b.
  if (isWord(previous) && isWord(next)) return "prohibited";
  if (isBrahmicBoundary(clusters, leftIndex, previous, next)) return "prohibited";
  // Terminal wrapping keeps a break after infix punctuation so narrow panes
  // can place the punctuation at the end of the preceding line. This is the
  // disclosed terminal tailoring of UAX #14 LB29.
  if (isLetterOrNumber(previous) && isNonEastAsianOpening(right, next)) return "prohibited";
  if (isNonEastAsianClosing(left, previous) && isLetterOrNumber(next)) return "prohibited";
  if (previous === "RI" && next === "RI") {
    return regionalIndicatorCount(clusters, leftIndex) % 2 === 0 ? "allowed" : "prohibited";
  }
  if (isEmojiModifierBoundary(left, right, previous, next)) return "prohibited";

  // LB31 is the default. This is what lets CJK, emoji, and punctuation that
  // has no earlier prohibition remain usable in a terminal viewport.
  return "allowed";
}

function effectiveClass(cluster: LineBreakCluster): LineBreakClass {
  const value = cluster.lineBreakClass;
  if (value === "AI" || value === "SG" || value === "XX") return "AL";
  if (value === "CJ") return "NS";
  if (value === "SA") {
    const first = firstCodePoint(cluster);
    const grapheme = graphemeClass(first);
    return grapheme === "Extend" || grapheme === "SpacingMark" ? "CM" : "AL";
  }
  if (value === "CM" || value === "ZWJ") return "AL";
  return value;
}

function isAfterZeroWidthSpace(clusters: readonly LineBreakCluster[], leftIndex: number): boolean {
  for (let index = leftIndex; index >= 0; index -= 1) {
    const value = effectiveClass(clusters[index] ?? emptyCluster());
    if (value === "SP") continue;
    return value === "ZW";
  }
  return false;
}

function isAfterOpeningPunctuation(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
): boolean {
  for (let index = leftIndex; index >= 0; index -= 1) {
    const cluster = clusters[index];
    if (cluster === undefined) return false;
    const value = effectiveClass(cluster);
    if (value === "SP") continue;
    return value === "OP";
  }
  return false;
}

function isBeforeNonstarter(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  next: LineBreakClass,
): boolean {
  if (next !== "NS") return false;
  const previous = previousNonSpaceClass(clusters, leftIndex);
  return previous === "CL" || previous === "CP";
}

function isBetweenDoubleHyphen(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  previous: LineBreakClass,
  next: LineBreakClass,
): boolean {
  if (next !== "B2") return false;
  if (previous === "B2") return true;
  return previousNonSpaceClass(clusters, leftIndex) === "B2";
}

function isWordInitialHyphen(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  previous: LineBreakClass,
  next: LineBreakClass,
): boolean {
  if (!["HY", "HH"].includes(previous) || !isWord(next)) return false;
  const before =
    leftIndex > 0 ? effectiveClass(clusters[leftIndex - 1] ?? emptyCluster()) : undefined;
  return before === undefined || ["BK", "CR", "LF", "NL", "SP", "ZW", "CB", "GL"].includes(before);
}

function isHebrewHyphenBoundary(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  previous: LineBreakClass,
  next: LineBreakClass,
): boolean {
  if (!["HY", "HH"].includes(previous) || next === "HL") return false;
  return leftIndex > 0 && effectiveClass(clusters[leftIndex - 1] ?? emptyCluster()) === "HL";
}

function isNumericBoundary(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  previous: LineBreakClass,
  next: LineBreakClass,
): boolean {
  if (isWord(previous) && next === "NU") return true;
  if (previous === "NU" && isWord(next)) return true;
  if (previous === "PR" && isIdeographic(next)) return true;
  if (isIdeographic(previous) && next === "PO") return true;
  if ((previous === "PR" || previous === "PO") && isWord(next)) return true;
  if (isWord(previous) && (next === "PR" || next === "PO")) return true;

  if (next === "PO" || next === "PR") {
    if (previous === "NU" || previous === "IS" || previous === "SY") return true;
    if (
      (previous === "CL" || previous === "CP") &&
      hasNumericExpressionBefore(clusters, leftIndex)
    ) {
      return true;
    }
  }

  if (next === "NU") {
    if (previous === "HY" || previous === "IS") return true;
    if (
      (previous === "PR" || previous === "PO") &&
      hasNumericExpressionAfter(clusters, leftIndex)
    ) {
      return true;
    }
    if (
      (previous === "OP" || previous === "PR" || previous === "PO") &&
      hasNumericExpressionAfter(clusters, leftIndex)
    ) {
      return true;
    }
    if (previous === "NU" && hasNumericExpressionBefore(clusters, leftIndex)) return true;
  }

  if ((previous === "PR" || previous === "PO") && next === "OP") {
    return hasNumericExpressionAfter(clusters, leftIndex);
  }
  return false;
}

function hasNumericExpressionBefore(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
): boolean {
  let index = leftIndex;
  while (index >= 0) {
    const value = effectiveClass(clusters[index] ?? emptyCluster());
    if (value === "SY" || value === "IS") {
      index -= 1;
      continue;
    }
    return value === "NU";
  }
  return false;
}

function hasNumericExpressionAfter(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
): boolean {
  let index = leftIndex + 1;
  while (index < clusters.length) {
    const value = effectiveClass(clusters[index] ?? emptyCluster());
    if (value === "OP" || value === "IS" || value === "SY") {
      index += 1;
      continue;
    }
    return value === "NU";
  }
  return false;
}

function isHangulBoundary(previous: LineBreakClass, next: LineBreakClass): boolean {
  if (previous === "JL") return ["JL", "JV", "H2", "H3"].includes(next);
  if (previous === "JV" || previous === "H2") return ["JV", "JT"].includes(next);
  if (previous === "JT" || previous === "H3") return next === "JT";
  return false;
}

function isHangul(value: LineBreakClass): boolean {
  return ["JL", "JV", "JT", "H2", "H3"].includes(value);
}

function isBrahmicBoundary(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  previous: LineBreakClass,
  next: LineBreakClass,
): boolean {
  const previousIsDottedCircle = isDottedCircle(clusters[leftIndex]);
  const nextIsDottedCircle = isDottedCircle(clusters[leftIndex + 1]);
  const previousStart = previous === "AK" || previous === "AS" || previousIsDottedCircle;
  const nextStart = next === "AK" || next === "AS" || nextIsDottedCircle;
  if (previous === "AP" && nextStart) return true;
  if (previousStart && ["VF", "VI"].includes(next)) return true;
  if (previous === "VI" && nextStart) {
    const before =
      leftIndex > 0 ? effectiveClass(clusters[leftIndex - 1] ?? emptyCluster()) : undefined;
    if (before === "AK" || before === "AS" || isDottedCircle(clusters[leftIndex - 1])) return true;
  }
  if (previousStart && nextStart) {
    const after = clusters[leftIndex + 2];
    if (after !== undefined && effectiveClass(after) === "VF") return true;
  }
  return false;
}

function isDottedCircle(cluster: LineBreakCluster | undefined): boolean {
  return firstCodePoint(cluster) === 0x25cc;
}

function isLetterOrNumber(value: LineBreakClass): boolean {
  return isWord(value) || value === "NU";
}

function isNonEastAsianOpening(cluster: LineBreakCluster, value: LineBreakClass): boolean {
  return value === "OP" && !isEastAsianCluster(cluster);
}

function isNonEastAsianClosing(cluster: LineBreakCluster, value: LineBreakClass): boolean {
  return value === "CP" && !isEastAsianCluster(cluster);
}

function isEastAsianCluster(cluster: LineBreakCluster): boolean {
  const width = rangeValue(EAST_ASIAN_WIDTH_RANGES, firstCodePoint(cluster));
  return width === "F" || width === "W" || width === "H";
}

function isEastAsianTextCluster(cluster: LineBreakCluster): boolean {
  const value = effectiveClass(cluster);
  return isIdeographic(value) || isHangul(value);
}

function isAfterQuote(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  right: LineBreakCluster,
): boolean {
  const previous = previousNonSpaceClass(clusters, leftIndex);
  return previous === "QU" && !isEastAsianTextCluster(right);
}

const OPENING_QUOTATION_CODE_POINTS = new Set([
  0x00ab, 0x2018, 0x201b, 0x201c, 0x201f, 0x2039, 0x2e02, 0x2e04, 0x2e09, 0x2e0c, 0x2e0f, 0x2e16,
  0x3008, 0x300a, 0x300c, 0x300e, 0x3010, 0x3014, 0x3016, 0x3018, 0x301a, 0x301d, 0xab5b,
]);

const CLOSING_QUOTATION_CODE_POINTS = new Set([
  0x00bb, 0x2019, 0x201a, 0x201d, 0x201e, 0x203a, 0x2e03, 0x2e05, 0x2e0a, 0x2e0d, 0x2e10, 0x2e17,
  0x3009, 0x300b, 0x300d, 0x300f, 0x3011, 0x3015, 0x3017, 0x3019, 0x301b,
]);

function isOpeningQuotation(cluster: LineBreakCluster): boolean {
  return OPENING_QUOTATION_CODE_POINTS.has(firstCodePoint(cluster));
}

function isClosingQuotation(cluster: LineBreakCluster): boolean {
  return CLOSING_QUOTATION_CODE_POINTS.has(firstCodePoint(cluster));
}

function isEmojiModifierBoundary(
  left: LineBreakCluster,
  right: LineBreakCluster,
  previous: LineBreakClass,
  next: LineBreakClass,
): boolean {
  if (next !== "EM") return false;
  return (
    previous === "EB" ||
    codePoints(left).some((codePoint) => hasExtendedPictographic(codePoint)) ||
    codePoints(right).some((codePoint) =>
      hasDataProperty(EMOJI_RANGES, codePoint, "Emoji_Modifier"),
    )
  );
}

function previousNonSpaceClass(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
): LineBreakClass | undefined {
  for (let index = leftIndex; index >= 0; index -= 1) {
    const cluster = clusters[index];
    if (cluster === undefined) continue;
    const value = effectiveClass(cluster);
    if (value === "SP") continue;
    return value;
  }
  return undefined;
}

function firstCodePoint(cluster: LineBreakCluster | undefined): number {
  return cluster?.text.codePointAt(0) ?? 0xfffd;
}

function codePoints(cluster: LineBreakCluster): readonly number[] {
  return Array.from(cluster.text, (value) => value.codePointAt(0) ?? 0xfffd);
}

function emptyCluster(): LineBreakCluster {
  return {
    text: "",
    sourceStart: 0,
    sourceEnd: 0,
    width: 0,
    lineBreakClass: "XX",
  };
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
  const clusterCodePoints = units.map((unit) => unit.codePoint);
  return Object.freeze({
    text: units.map((unit) => unit.value).join(""),
    sourceStart: first.sourceStart,
    sourceEnd: last.sourceEnd,
    width: clusterWidth(clusterCodePoints, ambiguousWidth),
    lineBreakClass: lineBreakClass(first.codePoint),
  });
}

function clusterWidth(clusterCodePoints: readonly number[], ambiguousWidth: 1 | 2): number {
  if (clusterCodePoints.length === 0) return 0;
  if (clusterCodePoints.some((codePoint) => isHardBreakCodePoint(codePoint))) return 0;
  let width = 1;
  for (const codePoint of clusterCodePoints) {
    const eastAsianWidth = rangeValue(EAST_ASIAN_WIDTH_RANGES, codePoint);
    if (eastAsianWidth === "W" || eastAsianWidth === "F") width = 2;
    else if (eastAsianWidth === "A") width = Math.max(width, ambiguousWidth);
  }
  if (
    clusterCodePoints.some((codePoint) =>
      hasDataProperty(EMOJI_RANGES, codePoint, "Emoji_Presentation"),
    ) ||
    clusterCodePoints.filter((codePoint) => lineBreakClass(codePoint) === "RI").length >= 2 ||
    (clusterCodePoints.length > 1 &&
      clusterCodePoints.some((codePoint) => hasExtendedPictographic(codePoint)))
  ) {
    width = 2;
  }
  if (
    clusterCodePoints.every((codePoint) =>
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
  "AK",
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
  "HH",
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
