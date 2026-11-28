// Bars are drawn with the diagrams plugin's canvas (anti-aliased shapes, built-in font, PNG
// encoder): nothing is downloaded and no image library is needed.
import { Canvas, box } from "../../diagrams/src/canvas.ts";
import { ADVANCE, GLYPH_HEIGHT } from "../../diagrams/src/font.ts";
import type { Configuration } from "./config.ts";

const THEMES = {
  dark: { canvas: "#191919", ink: "#ededed", subtle: "#9a9a9a", track: "#2a2a2e" },
  light: { canvas: "#f5f2ec", ink: "#1d1b18", subtle: "#6d675e", track: "#e4dfd5" },
} as const;
const PAD = 14;

export interface Bar {
  readonly label: string;
  readonly value: number;
  /** Drawn after the bar. */
  readonly text: string;
  readonly color: string;
}

export interface Picture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}

/** `text` cut at the front to fit `room` characters, so the end of a path stays. */
function tail(text: string, room: number): string {
  if (text.length <= room) return text;
  return room < 4
    ? text.slice(text.length - Math.max(0, room))
    : `..${text.slice(text.length - room + 2)}`;
}

/** Horizontal bars, one per row, the longest at full length: label, bar, value. */
export function barChart(bars: readonly Bar[], config: Configuration): Picture {
  const theme = THEMES[config.theme];
  const rowH = config.rowHeight;
  const width = config.chartWidth;
  const canvas = new Canvas(
    { width, height: PAD * 2 + Math.max(1, bars.length) * rowH },
    1,
    theme.canvas,
  );
  const size = (rowH * 0.4) / GLYPH_HEIGHT;
  const labelRoom = Math.floor((width * 0.34) / (ADVANCE * size));
  const valueRoom = Math.max(4, ...bars.map((bar) => bar.text.length)) * ADVANCE * size + 10;
  const x0 = PAD + labelRoom * ADVANCE * size + 10;
  const track = Math.max(10, width - PAD - x0 - valueRoom);
  const thick = rowH * 0.62;
  const peak = Math.max(1, ...bars.map((bar) => bar.value));
  bars.forEach((bar, at) => {
    const top = PAD + at * rowH;
    const middle = top + rowH / 2;
    canvas.text(tail(bar.label, labelRoom), PAD, middle - (GLYPH_HEIGHT * size) / 2, size, {
      color: theme.ink,
    });
    const length = Math.max(4, (track * bar.value) / peak);
    canvas.shape(
      box(x0 + track / 2, middle, track / 2, thick / 2, thick * 0.3),
      [x0, middle - thick / 2, x0 + track, middle + thick / 2],
      { color: theme.track },
    );
    canvas.shape(
      box(x0 + length / 2, middle, length / 2, thick / 2, thick * 0.3),
      [x0, middle - thick / 2, x0 + length, middle + thick / 2],
      { color: bar.color },
    );
    canvas.text(bar.text, x0 + track + 8, middle - (GLYPH_HEIGHT * size) / 2, size, {
      color: theme.subtle,
    });
  });
  return { png: canvas.png(), width: canvas.width, height: canvas.height };
}
