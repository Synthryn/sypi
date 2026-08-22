import { EAST_ASIAN_WIDTH_RANGES, EMOJI_RANGES } from "./unicode-data.ts";
import {
  hasDataProperty,
  hasExtendedPictographic,
  lineBreakClass,
  rangeValue,
} from "./unicode-class.ts";
import type { LineBreakClass, LineBreakCluster, LineBreakOpportunity } from "./line-break-types.ts";

export function classifyBoundary(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
): LineBreakOpportunity {
  return classifyBoundaryWithContext(clusters, leftIndex, buildRuleContext(clusters));
}

/**
 * Classifies every boundary in one pass over the cluster sequence.
 *
 * Several UAX rules look through spaces or numeric punctuation. Computing
 * those look-through values while classifying each boundary turns a long
 * run of spaces or numeric separators into quadratic work. The renderer is a
 * hot path, so keep the public single-boundary helper for callers while the
 * analysis path reuses this bounded context.
 */
export function classifyBoundaries(
  clusters: readonly LineBreakCluster[],
): readonly LineBreakOpportunity[] {
  const context = buildRuleContext(clusters);
  const boundaries: LineBreakOpportunity[] = [];
  for (let leftIndex = 0; leftIndex < clusters.length - 1; leftIndex += 1) {
    boundaries.push(classifyBoundaryWithContext(clusters, leftIndex, context));
  }
  return Object.freeze(boundaries);
}

interface RuleContext {
  readonly previousNonSpace: readonly (LineBreakClass | undefined)[];
  readonly numericBefore: readonly boolean[];
  readonly numericAfter: readonly boolean[];
  readonly regionalIndicatorRun: readonly number[];
}

function classifyBoundaryWithContext(
  clusters: readonly LineBreakCluster[],
  leftIndex: number,
  context: RuleContext,
): LineBreakOpportunity {
  const left = clusters[leftIndex];
  const right = clusters[leftIndex + 1];
  if (left === undefined || right === undefined) return "prohibited";

  const previous = effectiveClass(left, true);
  const next = effectiveClass(right, false);
  if (previous === "CR" && next === "LF") return "prohibited";
  if (isMandatoryClass(previous)) return "mandatory";
  if (isMandatoryClass(next)) return "prohibited";

  // LB9 keeps a combining mark attached to the preceding cluster. Grapheme
  // segmentation intentionally leaves controls and a few legacy marks as
  // separate clusters, so preserve the line-break rule explicitly here.
  if (
    (right.lineBreakClass === "CM" || right.lineBreakClass === "ZWJ" || next === "CM") &&
    previous !== "ZW" &&
    previous !== "SP"
  ) {
    return "prohibited";
  }

  // LB7 and LB8: explicit spaces and zero-width controls take precedence over
  // all of the tailorable punctuation rules below.
  if (next === "SP" || next === "ZW") return "prohibited";
  // ZWJ is normalized to AL when it starts a sequence, but LB8a still
  // prohibits a boundary immediately after the code point itself.
  if (left.lineBreakClass === "ZWJ") return "prohibited";
  if (previous === "ZW" || context.previousNonSpace[leftIndex] === "ZW") return "allowed";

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
  if (context.previousNonSpace[leftIndex] === "OP") return "prohibited";
  if (isBeforeNonstarter(context, leftIndex, next)) return "prohibited";
  if (isBetweenDoubleHyphen(context, leftIndex, previous, next)) return "prohibited";

  // LB19/LB19a also constrain a quote immediately following a space. Keep
  // this check before LB18 so a quote cannot inherit the ordinary space break.
  if (next === "QU" && isClosingQuotation(right)) return "prohibited";

  // LB18: every ordinary space is a legal break after the final space in a
  // run. Rules after LB18 can still constrain quotes and word-initial hyphens.
  if (previous === "SP") return "allowed";

  // LB19/LB19a: opening quotes stay with their following word. Closing quotes
  // already stay with the preceding word through the rule above, so a break
  // after the closing mark remains available.
  if (previous === "QU" && isOpeningQuotation(left)) return "prohibited";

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
  if (isNumericBoundary(context, leftIndex, previous, next)) return "prohibited";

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
    return (context.regionalIndicatorRun[leftIndex] ?? 0) % 2 === 0 ? "allowed" : "prohibited";
  }
  if (isEmojiModifierBoundary(left, right, previous, next)) return "prohibited";

  // LB31 is the default. This is what lets CJK, emoji, and punctuation that
  // has no earlier prohibition remain usable in a terminal viewport.
  return "allowed";
}

function buildRuleContext(clusters: readonly LineBreakCluster[]): RuleContext {
  const previousNonSpace: (LineBreakClass | undefined)[] = [];
  const numericBefore: boolean[] = [];
  const numericAfter: boolean[] = [];
  const regionalIndicatorRun: number[] = [];

  let nearestNonSpace: LineBreakClass | undefined;
  let nearestNumericBefore: LineBreakClass | undefined;
  let regionalCount = 0;
  for (let index = 0; index < clusters.length; index += 1) {
    const cluster = clusters[index];
    const value = effectiveClass(cluster ?? emptyCluster());

    const numericCandidate = isNumericSeparator(value) ? nearestNumericBefore : value;
    numericBefore.push(numericCandidate === "NU");
    if (!isNumericSeparator(value)) nearestNumericBefore = value;

    if (cluster?.lineBreakClass === "RI") {
      regionalCount += countRegionalIndicators(cluster);
    } else {
      regionalCount = 0;
    }
    regionalIndicatorRun.push(regionalCount);
    if (value !== "SP") nearestNonSpace = value;
    previousNonSpace.push(nearestNonSpace);
  }

  let nearestNumericAfter: LineBreakClass | undefined;
  for (let index = clusters.length - 1; index >= 0; index -= 1) {
    numericAfter[index] = nearestNumericAfter === "NU";
    const value = effectiveClass(clusters[index] ?? emptyCluster());
    if (!isNumericAfterSeparator(value)) nearestNumericAfter = value;
  }

  return Object.freeze({
    previousNonSpace: Object.freeze(previousNonSpace),
    numericBefore: Object.freeze(numericBefore),
    numericAfter: Object.freeze(numericAfter),
    regionalIndicatorRun: Object.freeze(regionalIndicatorRun),
  });
}

function effectiveClass(cluster: LineBreakCluster, asPrevious = true): LineBreakClass {
  const value = cluster.lineBreakClass;
  if (value === "AI" || value === "SG" || value === "XX") return "AL";
  if (value === "CJ") return "NS";
  // The default UAX #14 resolution treats South-East Asian script values as
  // complex-context marks for the right side of a boundary. Treating all SA
  // values this way is safer than relying on GraphemeBreakProperty: several
  // spacing vowels are GCB=Other but remain unbreakable under LB9.
  if (value === "SA") return asPrevious ? "AL" : "CM";
  if (value === "CM" || value === "ZWJ") return "AL";
  return value;
}

function isBeforeNonstarter(
  context: RuleContext,
  leftIndex: number,
  next: LineBreakClass,
): boolean {
  if (next !== "NS") return false;
  const previous = context.previousNonSpace[leftIndex];
  return previous === "CL" || previous === "CP";
}

function isBetweenDoubleHyphen(
  context: RuleContext,
  leftIndex: number,
  previous: LineBreakClass,
  next: LineBreakClass,
): boolean {
  if (next !== "B2") return false;
  if (previous === "B2") return true;
  return context.previousNonSpace[leftIndex] === "B2";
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
  context: RuleContext,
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
    if ((previous === "CL" || previous === "CP") && (context.numericBefore[leftIndex] ?? false)) {
      return true;
    }
  }

  if (next === "NU") {
    if (previous === "HY" || previous === "IS") return true;
    if ((previous === "PR" || previous === "PO") && (context.numericAfter[leftIndex] ?? false)) {
      return true;
    }
    if (
      (previous === "OP" || previous === "PR" || previous === "PO") &&
      (context.numericAfter[leftIndex] ?? false)
    ) {
      return true;
    }
    if (previous === "NU" && (context.numericBefore[leftIndex] ?? false)) return true;
  }

  if ((previous === "PR" || previous === "PO") && next === "OP") {
    return context.numericAfter[leftIndex] ?? false;
  }
  return false;
}

function isNumericSeparator(value: LineBreakClass): boolean {
  return value === "SY" || value === "IS";
}

function isNumericAfterSeparator(value: LineBreakClass): boolean {
  return value === "OP" || value === "IS" || value === "SY";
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

const OPENING_QUOTATION_CODE_POINTS = new Set<number>([
  0x00ab, 0x2018, 0x201b, 0x201c, 0x201f, 0x2039, 0x2e02, 0x2e04, 0x2e09, 0x2e0c, 0x2e0f, 0x2e16,
  0x3008, 0x300a, 0x300c, 0x300e, 0x3010, 0x3014, 0x3016, 0x3018, 0x301a, 0x301d, 0xab5b,
]);

const CLOSING_QUOTATION_CODE_POINTS = new Set<number>([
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

function countRegionalIndicators(cluster: LineBreakCluster): number {
  let count = 0;
  for (const value of cluster.text) {
    if (lineBreakClass(value.codePointAt(0) ?? 0) === "RI") count += 1;
  }
  return count;
}

export function isMandatoryCluster(cluster: LineBreakCluster): boolean {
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
