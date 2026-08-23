import { renderWrappedText } from "./render-layout.ts";
import { type InputLineRange } from "./input-line-break.ts";
import { segmentUnicode, type UnicodeProfileId, type UnicodeSpan } from "./unicode.ts";

export type { InputLineRange } from "./input-line-break.ts";

export function renderExplicitMultilineWindow(
  display: string,
  lines: readonly InputLineRange[],
  topLine: number,
  leftColumn: number,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  semanticOwner: string,
  hitOwner: string | null,
): readonly UnicodeSpan[] | null {
  const spans: UnicodeSpan[] = [];
  for (let row = 0; row < rows; row += 1) {
    const line = lines[topLine + row];
    if (line === undefined) break;
    const start = inputLineOffsetAtColumn(display, line, leftColumn, profile);
    const rendered = renderWrappedText(
      display.slice(start, line.end),
      columns,
      1,
      profile,
      semanticOwner,
      hitOwner,
      false,
    );
    if (!rendered.ok) return null;
    for (const span of rendered.value) {
      spans.push(
        Object.freeze({
          ...span,
          row,
          sourceEnd: span.sourceEnd + start,
          sourceStart: span.sourceStart + start,
        }),
      );
    }
  }
  return Object.freeze(spans);
}

export function inputLineOffsetAtColumn(
  display: string,
  line: InputLineRange,
  leftColumn: number,
  profile: UnicodeProfileId,
): number {
  const lineText = display.slice(line.start, line.end);
  const segmented = segmentUnicode({ profile, text: lineText });
  if (!segmented.ok) return line.start;
  const cluster = segmented.value.clusters[leftColumn];
  return line.start + (cluster?.sourceStart ?? lineText.length);
}

export function inputLineIndexAt(lines: readonly InputLineRange[], offset: number): number {
  let lower = 0;
  let upper = lines.length;
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    const line = lines[middle];
    if (line === undefined || line.start > offset) upper = middle;
    else lower = middle + 1;
  }
  return Math.max(0, lower - 1);
}
