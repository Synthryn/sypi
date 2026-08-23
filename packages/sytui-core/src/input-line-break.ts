export interface InputLineRange {
  readonly start: number;
  readonly end: number;
}

/** Return the UTF-16 width of a terminal/editor hard-break at an offset. */
export function inputLineBreakLength(value: string, index: number): number {
  const codePoint = value.codePointAt(index);
  if (codePoint === undefined) return 0;
  if (codePoint === 0x0d) return value.codePointAt(index + 1) === 0x0a ? 2 : 1;
  return codePoint === 0x0a ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    codePoint === 0x85 ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
    ? 1
    : 0;
}

export function inputLineRanges(value: string): readonly InputLineRange[] {
  const lines: InputLineRange[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const breakLength = inputLineBreakLength(value, index);
    if (breakLength === 0) continue;
    lines.push(Object.freeze({ end: index, start }));
    index += breakLength - 1;
    start = index + 1;
  }
  lines.push(Object.freeze({ end: value.length, start }));
  return Object.freeze(lines);
}
