// The picture is drawn with the diagrams plugin's canvas (anti-aliased shapes, built-in font, PNG
// encoder): nothing is downloaded and no image library is needed.
import { Canvas, box } from "../../diagrams/src/canvas.ts";
import { ADVANCE, GLYPH_HEIGHT } from "../../diagrams/src/font.ts";
import { percent, time, type Row } from "./compare.ts";
import type { Configuration } from "./config.ts";
import type { Result } from "./parse.ts";

const THEMES = {
  dark: {
    canvas: "#191919",
    ink: "#ededed",
    subtle: "#9a9a9a",
    slower: "#e5534b",
    faster: "#3fb950",
    same: "#7d8590",
    bar: "#5b9dd9",
  },
  light: {
    canvas: "#f5f2ec",
    ink: "#1d1b18",
    subtle: "#6d675e",
    slower: "#c9342c",
    faster: "#1f8a3a",
    same: "#8a847a",
    bar: "#2f6fb0",
  },
} as const;
const PAD = 12;
const HEAD = 30;
const NAME_MAX = 32;
const VALUE_ROOM = 90;

const short = (name: string) =>
  name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 2)}..` : name;

interface Bar {
  readonly label: string;
  readonly value: number;
  readonly text: string;
  readonly color: keyof (typeof THEMES)["dark"];
}

/**
 * The run as horizontal bars. With a comparison: percent change either side of a centre line, slower
 * in red to the right, faster in green to the left, dashed lines at the regression threshold.
 * Without: the mean time of each benchmark.
 */
export function chart(
  results: readonly Result[],
  rows: readonly Row[] | undefined,
  title: string,
  config: Configuration,
): { png: Buffer; width: number; height: number } {
  const theme = THEMES[config.chartTheme];
  const compared = rows?.filter((row) => row.change !== undefined) ?? [];
  const bars: Bar[] =
    rows === undefined
      ? results.map((r) => ({ label: r.name, value: r.meanNs, text: time(r.meanNs), color: "bar" }))
      : compared.map((row) => ({
          label: row.name,
          value: row.change ?? 0,
          text: percent(row.change ?? 0),
          color: row.status === "slower" ? "slower" : row.status === "faster" ? "faster" : "same",
        }));
  const shown = bars.slice(0, config.maxRows);
  const h = config.barHeight;
  const size = h * 0.075;
  const labelW =
    Math.max(1, ...shown.map((bar) => short(bar.label).length)) * ADVANCE * size + 2 * PAD;
  const width = config.chartWidth;
  const height = HEAD + Math.max(1, shown.length) * (h + 6) + PAD;
  const canvas = new Canvas({ width, height }, 1, theme.canvas);
  canvas.text(title.length > 90 ? `${title.slice(0, 88)}..` : title, PAD, 9, 1.5, {
    color: theme.ink,
  });
  if (shown.length === 0) {
    canvas.text("Nothing to compare", PAD, HEAD + 4, size, { color: theme.subtle });
    return { png: canvas.png(), width, height };
  }
  const area = Math.max(40, width - labelW - PAD - VALUE_ROOM);
  const peak = Math.max(...shown.map((bar) => Math.abs(bar.value)));
  const scale = rows === undefined ? peak : Math.max(peak, config.thresholdPercent * 2) * 1.1;
  const zero = rows === undefined ? labelW : labelW + area / 2;
  const reach = rows === undefined ? area : area / 2;
  const textY = (top: number) => top + (h - GLYPH_HEIGHT * size) / 2;
  if (rows !== undefined)
    for (const side of [-1, 1]) {
      const x = zero + (side * config.thresholdPercent * reach) / scale;
      canvas.line(
        [
          [x, HEAD - 4],
          [x, height - PAD / 2],
        ],
        1,
        { color: theme.subtle, opacity: 0.6 },
        [4, 4],
      );
    }
  canvas.line(
    [
      [zero, HEAD - 4],
      [zero, height - PAD / 2],
    ],
    1,
    { color: theme.subtle },
  );
  for (const [at, bar] of shown.entries()) {
    const top = HEAD + at * (h + 6);
    canvas.text(short(bar.label), PAD, textY(top), size, { color: theme.ink });
    const length = Math.max(1, (Math.abs(bar.value) * reach) / scale);
    const left = bar.value < 0 ? zero - length : zero;
    canvas.shape(
      box(left + length / 2, top + h / 2, length / 2, h / 2, 2),
      [left, top, left + length, top + h],
      {
        color: theme[bar.color],
      },
    );
    if (bar.value < 0)
      canvas.text(bar.text, left - 4, textY(top), size, { color: theme.ink }, "right");
    else canvas.text(bar.text, left + length + 4, textY(top), size, { color: theme.ink });
  }
  return { png: canvas.png(), width, height };
}
