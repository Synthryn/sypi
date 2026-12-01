// The charts are drawn with the client's diagram canvas (anti-aliased shapes, built-in font, PNG
// encoder): nothing is downloaded and no image library is needed.
import { Canvas, box, ellipse } from "../../../apps/sypi/src/features/diagrams/engine/canvas.ts";
import { ADVANCE, GLYPH_HEIGHT } from "../../../apps/sypi/src/features/diagrams/engine/font.ts";
import { duration, money, percent, tokens } from "./format.ts";
import type { DayPoint } from "./query.ts";
import { clip } from "sypi/sdk/host";

const THEMES = {
  dark: {
    canvas: "#191919",
    ink: "#ededed",
    subtle: "#9a9a9a",
    raised: "#2a2a2e",
    input: "#4f9cf9",
    output: "#58c08a",
    cost: "#f0a23a",
    accent: "#a78bfa",
  },
  light: {
    canvas: "#f5f2ec",
    ink: "#1d1b18",
    subtle: "#6d675e",
    raised: "#e4dfd5",
    input: "#2f5fb8",
    output: "#237a47",
    cost: "#b86e0a",
    accent: "#6b4fc4",
  },
} as const;
export type Theme = keyof typeof THEMES;

const PAD = 14;
/** Day labels under the bars, the newest always shown and every few before it; kept inside the picture. */
function dayLabels(
  canvas: Canvas,
  color: string,
  days: readonly DayPoint[],
  width: number,
  base: number,
) {
  const slot = (width - PAD * 2) / days.length;
  const every = Math.ceil(days.length / Math.max(1, Math.floor((width - PAD * 2) / (7 * cw))));
  const half = (5 * cw) / 2;
  days.forEach((day, index) => {
    if ((days.length - 1 - index) % every !== 0) return;
    const x = Math.min(width - PAD - half, Math.max(PAD + half, PAD + slot * (index + 0.5)));
    canvas.text(day.day.slice(5), x, base + 8, TEXT, { color }, "center");
  });
}

const TEXT = 2;
const TITLE_ROW = 34;
const ROW = 30;
const PLOT = 110;

export interface Picture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}
export interface Row {
  readonly label: string;
  readonly value: number;
  /** Right-hand text, such as "45% - 1.2M". */
  readonly note: string;
}

const cw = TEXT * ADVANCE;
const capital = TEXT * GLYPH_HEIGHT;

function start(theme: Theme, width: number, height: number, title: string, subtitle: string) {
  const colors = THEMES[theme];
  const canvas = new Canvas({ width, height }, 1, colors.canvas);
  canvas.text(title, PAD, PAD, TEXT * 1.15, { color: colors.ink });
  if (subtitle !== "")
    canvas.text(subtitle, width - PAD, PAD, TEXT, { color: colors.subtle }, "right");
  return { canvas, colors };
}

const done = (canvas: Canvas): Picture => ({
  png: canvas.png(),
  width: canvas.width,
  height: canvas.height,
});

function empty(theme: Theme, width: number, title: string, message: string): Picture {
  const { canvas, colors } = start(theme, width, TITLE_ROW + 56, title, "");
  canvas.text(message, PAD, TITLE_ROW + 14, TEXT, { color: colors.subtle });
  return done(canvas);
}

/** One horizontal bar per row, scaled to the biggest; the label is on the left, the note on the right. */
export function rowsPicture(
  theme: Theme,
  width: number,
  title: string,
  rows: readonly Row[],
  none: string,
  color: "input" | "output" | "cost" | "accent" = "input",
): Picture {
  if (rows.length === 0) return empty(theme, width, title, none);
  const { canvas, colors } = start(theme, width, TITLE_ROW + rows.length * ROW + PAD, title, "");
  const label = Math.min(24, Math.max(6, ...rows.map((row) => row.label.length)));
  const note = Math.max(...rows.map((row) => row.note.length));
  const left = PAD + label * cw + PAD;
  const room = Math.max(40, width - left - PAD - note * cw - PAD);
  const top = Math.max(1, ...rows.map((row) => row.value));
  rows.forEach((row, index) => {
    const y = TITLE_ROW + index * ROW;
    const middle = y + ROW / 2;
    canvas.text(clip(row.label, label), PAD, middle - capital / 2, TEXT, { color: colors.ink });
    const length = Math.max(3, (row.value / top) * room);
    canvas.shape(
      box(left + length / 2, middle, length / 2, 8, 4),
      [left, middle - 8, left + length, middle + 8],
      { color: colors[color] },
    );
    canvas.text(
      row.note,
      width - PAD,
      middle - capital / 2,
      TEXT,
      { color: colors.subtle },
      "right",
    );
  });
  return done(canvas);
}

/** Tokens per day as stacked input and output bars, with the day's cost as a dot when any is known. */
export function tokensPicture(theme: Theme, width: number, days: readonly DayPoint[]): Picture {
  const colors = THEMES[theme];
  const sum = days.reduce((total, day) => total + day.input + day.output, 0);
  if (sum === 0)
    return empty(theme, width, "Tokens and cost per day", "No requests in this range yet.");
  const spend = days.reduce((total, day) => total + day.usd, 0);
  const height = TITLE_ROW + PLOT + 64;
  const { canvas } = start(
    theme,
    width,
    height,
    "Tokens and cost per day",
    `${tokens(sum)} tokens${spend > 0 ? `  ${money(spend)}` : ""}`,
  );
  const base = TITLE_ROW + PLOT;
  const slot = (width - PAD * 2) / days.length;
  const bar = Math.max(2, Math.min(36, slot * 0.7));
  const topTokens = Math.max(1, ...days.map((day) => day.input + day.output));
  const topCost = Math.max(1e-9, ...days.map((day) => day.usd));
  canvas.line(
    [
      [PAD, base + 1],
      [width - PAD, base + 1],
    ],
    1,
    { color: colors.raised },
  );
  days.forEach((day, index) => {
    const x = PAD + slot * index + (slot - bar) / 2;
    const input = (day.input / topTokens) * (PLOT - 14);
    const output = (day.output / topTokens) * (PLOT - 14);
    if (input > 0)
      canvas.shape(
        box(x + bar / 2, base - input / 2, bar / 2, input / 2),
        [x, base - input, x + bar, base],
        {
          color: colors.input,
        },
      );
    if (output > 0)
      canvas.shape(
        box(x + bar / 2, base - input - output / 2, bar / 2, output / 2),
        [x, base - input - output, x + bar, base - input],
        { color: colors.output },
      );
    if (day.usd > 0) {
      const y = base - (day.usd / topCost) * (PLOT - 14);
      canvas.shape(ellipse(x + bar / 2, y, 4, 4), [x, y - 4, x + bar, y + 4], {
        color: colors.cost,
      });
    }
  });
  dayLabels(canvas, colors.subtle, days, width, base);
  const legend = base + 34;
  let at = PAD;
  for (const [name, color] of [
    ["input", colors.input],
    ["output", colors.output],
    ["cost", colors.cost],
  ] as const) {
    canvas.shape(
      box(at + 5, legend + capital / 2, 5, 5, 2),
      [at, legend, at + 10, legend + capital],
      { color },
    );
    canvas.text(name, at + 16, legend, TEXT, { color: colors.subtle });
    at += 16 + name.length * cw + 18;
  }
  return done(canvas);
}

/** Average time people took to answer an approval, per day. */
export function waitPicture(theme: Theme, width: number, days: readonly DayPoint[]): Picture {
  const colors = THEMES[theme];
  const waited = days.reduce((total, day) => total + day.waited, 0);
  if (waited === 0)
    return empty(theme, width, "Approval wait", "No approvals were answered in this range.");
  const total = days.reduce((sum, day) => sum + day.waitMs, 0);
  const { canvas } = start(
    theme,
    width,
    TITLE_ROW + 80 + 30,
    "Approval wait",
    `average ${duration(total / waited)}`,
  );
  const base = TITLE_ROW + 80;
  const slot = (width - PAD * 2) / days.length;
  const bar = Math.max(2, Math.min(36, slot * 0.7));
  const average = days.map((day) => (day.waited === 0 ? 0 : day.waitMs / day.waited));
  const top = Math.max(1, ...average);
  canvas.line(
    [
      [PAD, base + 1],
      [width - PAD, base + 1],
    ],
    1,
    { color: colors.raised },
  );
  average.forEach((value, index) => {
    const height = Math.max(value > 0 ? 3 : 0, (value / top) * 68);
    if (height === 0) return;
    const x = PAD + slot * index + (slot - bar) / 2;
    canvas.shape(
      box(x + bar / 2, base - height / 2, bar / 2, height / 2),
      [x, base - height, x + bar, base],
      {
        color: colors.accent,
      },
    );
  });
  dayLabels(canvas, colors.subtle, days, width, base);
  return done(canvas);
}

/** The note of a model-mix row: its share of the tokens and their count. */
export const mixNote = (part: number, whole: number): string =>
  `${percent(part, whole)} - ${tokens(part)}`;
