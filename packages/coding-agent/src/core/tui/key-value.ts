import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { LineBuilder } from "./component.ts";
import type { Foreground, StyledText } from "./span.ts";
import { renderStyledText, styledWidth } from "./span.ts";

export interface KeyValueRow {
  readonly label: StyledText;
  readonly value: StyledText;
}

export interface KeyValueOptions {
  readonly gap?: number;
  readonly labelAlign?: "left" | "center" | "right";
  readonly collapseBelow?: number;
  readonly empty?: StyledText;
}

function fit(line: string, width: number): string {
  if (width <= 0) return "";
  return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

function wrap(text: StyledText, width: number, fg: Foreground): string[] {
  const source = renderStyledText(text, { fg, bg: (_role, value) => value });
  const words = source
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line !== "" && visibleWidth(`${line} ${word}`) > width) {
      lines.push(line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  if (line !== "") lines.push(line);
  return lines.flatMap((wrappedLine) => {
    if (visibleWidth(wrappedLine) <= width) return [wrappedLine];
    return hardBreak(wrappedLine, width);
  });
}

// esc : CSI ...m styling and OSC 8 hyperlink sequences are zero-width.
const ZERO_WIDTH_SEQUENCE = new RegExp(
  `^(?:${String.fromCharCode(27)}\\[[0-9;]*m|${String.fromCharCode(27)}\\]8;[^${String.fromCharCode(7)}]*${String.fromCharCode(7)})`,
  "u",
);

/**
 * Split an over-wide word into width-sized pieces without losing characters.
 * truncateToWidth cannot be used here: it appends a reset sequence to a
 * styled cut, so advancing the source by the piece's length skips real
 * characters. Each piece is a true prefix of the remaining source.
 */
function hardBreak(source: string, width: number): string[] {
  const pieces: string[] = [];
  let remaining = source;
  while (remaining !== "") {
    let visible = 0;
    let index = 0;
    while (index < remaining.length) {
      const sequence = ZERO_WIDTH_SEQUENCE.exec(remaining.slice(index));
      if (sequence !== null) {
        index += sequence[0].length;
        continue;
      }
      const character = String.fromCodePoint(remaining.codePointAt(index) ?? 32);
      const characterWidth = visibleWidth(character);
      if (visible > 0 && visible + characterWidth > width) break;
      visible += characterWidth;
      index += character.length;
    }
    pieces.push(remaining.slice(0, index));
    remaining = remaining.slice(index);
  }
  return pieces;
}

/** Render responsive label/value rows with an aligned value column. */
export function keyValue(
  rows: readonly KeyValueRow[],
  fg: Foreground,
  options: KeyValueOptions = {},
): LineBuilder {
  const gap = Math.max(0, options.gap ?? 2);
  const alignment = options.labelAlign ?? "left";
  const collapseBelow = options.collapseBelow ?? 0;
  return (width: number): string[] => {
    if (rows.length === 0)
      return [
        fit(
          renderStyledText(options.empty ?? "no fields", { fg, bg: (_role, text) => text }),
          width,
        ),
      ];
    const labelColumn = Math.max(1, ...rows.map((row) => styledWidth(row.label)));
    const valueColumn = width - labelColumn - gap;
    if (width < collapseBelow || valueColumn < 8) {
      return rows.flatMap((row) => [
        fit(renderStyledText(row.label, { fg, bg: (_role, text) => text }), width),
        ...wrap(row.value, Math.max(1, width - 2), fg).map((line) => `  ${line}`),
      ]);
    }
    return rows.flatMap((row) => {
      const label = renderStyledText(row.label, { fg, bg: (_role, text) => text });
      const slack = Math.max(0, labelColumn - styledWidth(row.label));
      const leading =
        alignment === "right" ? slack : alignment === "center" ? Math.floor(slack / 2) : 0;
      const padded = `${" ".repeat(leading)}${label}${" ".repeat(slack - leading)}`;
      const hanging = " ".repeat(labelColumn + gap);
      return wrap(row.value, valueColumn, fg).map((line, index) =>
        index === 0 ? `${padded}${" ".repeat(gap)}${line}` : `${hanging}${line}`,
      );
    });
  };
}
