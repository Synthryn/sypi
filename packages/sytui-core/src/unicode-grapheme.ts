import {
  graphemeClass,
  hasExtendedPictographic,
  incbClass,
  lineBreakClass,
} from "./unicode-class.ts";
import { unicodeClusterWidth } from "./unicode-width.ts";
import type { DecodedUnit, GraphemeUnit, RawCluster, UnicodeProfile } from "./unicode-types.ts";

export function splitGraphemeUnits<T extends GraphemeUnit>(
  units: readonly T[],
): readonly (readonly T[])[] {
  if (units.length === 0) return Object.freeze([]);
  const clusters: T[][] = [];
  let start = 0;
  let regionalIndicatorsBefore =
    graphemeClass(units[0]?.codePoint ?? 0) === "Regional_Indicator" ? 1 : 0;
  for (let index = 1; index < units.length; index += 1) {
    if (shouldBreakGrapheme(units, index, regionalIndicatorsBefore)) {
      clusters.push(units.slice(start, index));
      start = index;
    }
    regionalIndicatorsBefore =
      graphemeClass(units[index]?.codePoint ?? 0) === "Regional_Indicator"
        ? regionalIndicatorsBefore + 1
        : 0;
  }
  clusters.push(units.slice(start));
  return Object.freeze(clusters.map((cluster) => Object.freeze(cluster)));
}

export function shouldBreakGrapheme(
  units: readonly GraphemeUnit[],
  index: number,
  regionalIndicatorsBefore?: number,
): boolean {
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
    return shouldBreakRegionalIndicators(units, index, regionalIndicatorsBefore);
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

function shouldBreakRegionalIndicators(
  units: readonly GraphemeUnit[],
  index: number,
  regionalIndicatorsBefore: number | undefined,
): boolean {
  const count = regionalIndicatorsBefore ?? regionalIndicatorCount(units, index);
  return count % 2 === 0;
}

function regionalIndicatorCount(units: readonly GraphemeUnit[], index: number): number {
  let count = 0;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (graphemeClass(units[cursor]?.codePoint ?? 0) !== "Regional_Indicator") break;
    count += 1;
  }
  return count;
}

function indicConjunctContinues(units: readonly GraphemeUnit[], index: number): boolean {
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

export function buildRawClusters(
  units: readonly DecodedUnit[],
  profile: UnicodeProfile,
): readonly RawCluster[] {
  return splitGraphemeUnits(units).map((cluster) => buildRawCluster(cluster, profile));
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
    const text = escapeControl(first.codePoint);
    return {
      units,
      text,
      sourceStart: first.sourceStart,
      sourceEnd: last.sourceEnd,
      width: text.length,
      kind: "control",
      lineBreakClass: lineBreak,
    };
  }
  return {
    units,
    text: units.map((unit) => unit.text).join(""),
    sourceStart: first.sourceStart,
    sourceEnd: last.sourceEnd,
    width: unicodeClusterWidth(codePoints, profile),
    kind: units.some((unit) => unit.replacement) ? "replacement" : "text",
    lineBreakClass: lineBreak,
  };
}

function isMandatoryLineBreak(value: string): boolean {
  return value === "BK" || value === "CR" || value === "LF" || value === "NL";
}

function escapeControl(codePoint: number): string {
  if (codePoint === 0x1b) return "\\x1B";
  return `\\u{${codePoint.toString(16).toUpperCase()}}`;
}
