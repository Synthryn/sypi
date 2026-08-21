import { EAST_ASIAN_WIDTH_RANGES, EMOJI_RANGES } from "./unicode-data.ts";
import {
  graphemeClass,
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
