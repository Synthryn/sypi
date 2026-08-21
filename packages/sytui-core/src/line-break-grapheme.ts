import { lineBreakClass } from "./unicode-class.ts";
import { splitGraphemeUnits } from "./unicode-grapheme.ts";
import { lineBreakClusterWidth } from "./unicode-width.ts";
import type { LineBreakCluster } from "./line-break-types.ts";
import type { GraphemeUnit } from "./unicode-types.ts";

interface LineBreakUnit extends GraphemeUnit {
  readonly value: string;
}

export function buildLineBreakClusters(text: string, ambiguousWidth: 1 | 2): LineBreakCluster[] {
  const units: LineBreakUnit[] = [];
  let sourceStart = 0;
  for (const value of text) {
    units.push(
      Object.freeze({
        value,
        text: value,
        codePoint: value.codePointAt(0) ?? 0xfffd,
        sourceStart,
        sourceEnd: sourceStart + value.length,
      }),
    );
    sourceStart += value.length;
  }
  return splitGraphemeUnits(units).map((cluster) => buildLineBreakCluster(cluster, ambiguousWidth));
}

function buildLineBreakCluster(
  units: readonly LineBreakUnit[],
  ambiguousWidth: 1 | 2,
): LineBreakCluster {
  const first = units[0];
  const last = units[units.length - 1];
  if (first === undefined || last === undefined) throw new Error("line-break cluster is empty");
  const clusterCodePoints = units.map((unit) => unit.codePoint);
  return Object.freeze({
    text: units.map((unit) => unit.value).join(""),
    sourceStart: first.sourceStart,
    sourceEnd: last.sourceEnd,
    width: lineBreakClusterWidth(clusterCodePoints, ambiguousWidth),
    lineBreakClass: lineBreakClass(first.codePoint),
  });
}
