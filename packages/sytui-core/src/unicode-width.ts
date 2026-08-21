import { EAST_ASIAN_WIDTH_RANGES, EMOJI_RANGES } from "./unicode-data.ts";
import {
  graphemeClass,
  hasDataProperty,
  hasExtendedPictographic,
  lineBreakClass,
  rangeValue,
} from "./unicode-class.ts";
import type { LineBreakClass } from "./line-break-types.ts";
import type { UnicodeProfile } from "./unicode-types.ts";

export function unicodeClusterWidth(
  codePoints: readonly number[],
  profile: UnicodeProfile,
): number {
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
  const regionalIndicatorCount = codePoints.filter(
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
    regionalIndicatorCount >= 2 ||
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

export function lineBreakClusterWidth(
  codePoints: readonly number[],
  ambiguousWidth: 1 | 2,
): number {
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
    (codePoints.length > 1 && codePoints.some(hasExtendedPictographic))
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

export function isHardBreakCodePoint(codePoint: number): boolean {
  const value = lineBreakClass(codePoint);
  return value === "BK" || value === "CR" || value === "LF" || value === "NL";
}

export function isMandatoryLineBreakClass(value: LineBreakClass): boolean {
  return value === "BK" || value === "CR" || value === "LF" || value === "NL";
}
