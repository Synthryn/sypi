import { inputLineBreakLength } from "./input-line-break.ts";

export interface InputDisplayOffsetMap {
  readonly displayOffsetAtSourceOffset: (offset: number) => number;
  readonly sourceOffsetAtDisplayOffset: (offset: number) => number;
}

interface InputDisplayBreak {
  readonly displayEnd: number;
  readonly displayStart: number;
  readonly removedBefore: number;
  readonly sourceEnd: number;
  readonly sourceStart: number;
}

export function createInputDisplayOffsetMap(value: string, display: string): InputDisplayOffsetMap {
  const breaks: InputDisplayBreak[] = [];
  let displayCursor = 0;
  let removedUnits = 0;
  let sourceSegmentStart = 0;
  for (let sourceCursor = 0; sourceCursor < value.length; sourceCursor += 1) {
    const breakLength = inputLineBreakLength(value, sourceCursor);
    if (breakLength === 0) continue;
    displayCursor += sourceCursor - sourceSegmentStart;
    breaks.push({
      displayEnd: displayCursor + 1,
      displayStart: displayCursor,
      removedBefore: removedUnits,
      sourceEnd: sourceCursor + breakLength,
      sourceStart: sourceCursor,
    });
    displayCursor += 1;
    removedUnits += breakLength - 1;
    sourceCursor += breakLength - 1;
    sourceSegmentStart = sourceCursor + 1;
  }

  const displayOffsetAtSourceOffset = (requested: number): number => {
    const offset = Math.min(value.length, Math.max(0, requested));
    const lineBreak = lastInputDisplayBreakAtOrBefore(breaks, offset, "sourceStart");
    if (lineBreak === undefined) return offset;
    if (offset < lineBreak.sourceEnd) return lineBreak.displayStart;
    if (offset === lineBreak.sourceEnd) return lineBreak.displayEnd;
    return Math.min(
      display.length,
      offset - lineBreak.removedBefore - (lineBreak.sourceEnd - lineBreak.sourceStart - 1),
    );
  };

  const sourceOffsetAtDisplayOffset = (requested: number): number => {
    const offset = Math.min(display.length, Math.max(0, requested));
    const lineBreak = lastInputDisplayBreakAtOrBefore(breaks, offset, "displayStart");
    if (lineBreak === undefined) return offset;
    if (offset <= lineBreak.displayStart) {
      return Math.min(value.length, offset + lineBreak.removedBefore);
    }
    if (offset <= lineBreak.displayEnd) return lineBreak.sourceEnd;
    return Math.min(
      value.length,
      offset + lineBreak.removedBefore + (lineBreak.sourceEnd - lineBreak.sourceStart - 1),
    );
  };

  return Object.freeze({ displayOffsetAtSourceOffset, sourceOffsetAtDisplayOffset });
}

function lastInputDisplayBreakAtOrBefore(
  breaks: readonly InputDisplayBreak[],
  offset: number,
  field: "displayStart" | "sourceStart",
): InputDisplayBreak | undefined {
  let lower = 0;
  let upper = breaks.length;
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    const lineBreak = breaks[middle];
    if (lineBreak === undefined || lineBreak[field] > offset) upper = middle;
    else lower = middle + 1;
  }
  return breaks[lower - 1];
}
