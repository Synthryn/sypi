import {
  EMOJI_RANGES,
  GRAPHEME_BREAK_RANGES,
  INDIC_CONJUNCT_BREAK_RANGES,
  LINE_BREAK_RANGES,
} from "./unicode-data.ts";
import type { LineBreakClass } from "./line-break-types.ts";
import type { DataRange, GraphemeClass, IncbClass } from "./unicode-types.ts";

const LINE_BREAK_CLASSES = new Set<string>([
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

export function rangeValue(ranges: readonly DataRange[], codePoint: number): string | undefined {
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

export function graphemeClass(codePoint: number): GraphemeClass {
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

export function incbClass(codePoint: number): IncbClass {
  const value = rangeValue(INDIC_CONJUNCT_BREAK_RANGES, codePoint);
  if (value === "Consonant" || value === "Extend" || value === "Linker") return value;
  return undefined;
}

export function lineBreakClass(codePoint: number): LineBreakClass {
  const value = rangeValue(LINE_BREAK_RANGES, codePoint) ?? "XX";
  return isLineBreakClass(value) ? value : "XX";
}

export function hasExtendedPictographic(codePoint: number): boolean {
  return hasDataProperty(EMOJI_RANGES, codePoint, "Extended_Pictographic");
}

export function hasDataProperty(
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

export function isLineBreakClass(value: string): value is LineBreakClass {
  return LINE_BREAK_CLASSES.has(value);
}
