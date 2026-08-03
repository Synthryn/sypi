/**
 * Armin says hi! A fun easter egg with XBM art.
 */

import type { Component, TUI } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";

const WIDTH = 31;
const HEIGHT = 36;
// XBM stores each row least-significant bit first; zero denotes foreground.
const BITS = [
  0xff, 0xff, 0xff, 0x7f, 0xff, 0xf0, 0xff, 0x7f, 0xff, 0xed, 0xff, 0x7f, 0xff, 0xdb, 0xff, 0x7f,
  0xff, 0xb7, 0xff, 0x7f, 0xff, 0x77, 0xfe, 0x7f, 0x3f, 0xf8, 0xfe, 0x7f, 0xdf, 0xff, 0xfe, 0x7f,
  0xdf, 0x3f, 0xfc, 0x7f, 0x9f, 0xc3, 0xfb, 0x7f, 0x6f, 0xfc, 0xf4, 0x7f, 0xf7, 0x0f, 0xf7, 0x7f,
  0xf7, 0xff, 0xf7, 0x7f, 0xf7, 0xff, 0xe3, 0x7f, 0xf7, 0x07, 0xe8, 0x7f, 0xef, 0xf8, 0x67, 0x70,
  0x0f, 0xff, 0xbb, 0x6f, 0xf1, 0x00, 0xd0, 0x5b, 0xfd, 0x3f, 0xec, 0x53, 0xc1, 0xff, 0xef, 0x57,
  0x9f, 0xfd, 0xee, 0x5f, 0x9f, 0xfc, 0xae, 0x5f, 0x1f, 0x78, 0xac, 0x5f, 0x3f, 0x00, 0x50, 0x6c,
  0x7f, 0x00, 0xdc, 0x77, 0xff, 0xc0, 0x3f, 0x78, 0xff, 0x01, 0xf8, 0x7f, 0xff, 0x03, 0x9c, 0x78,
  0xff, 0x07, 0x8c, 0x7c, 0xff, 0x0f, 0xce, 0x78, 0xff, 0xff, 0xcf, 0x7f, 0xff, 0xff, 0xcf, 0x78,
  0xff, 0xff, 0xdf, 0x78, 0xff, 0xff, 0xdf, 0x7d, 0xff, 0xff, 0x3f, 0x7e, 0xff, 0xff, 0xff, 0x7f,
];

const BYTES_PER_ROW = Math.ceil(WIDTH / 8);
// One terminal half-block represents two vertical image pixels.
const DISPLAY_HEIGHT = Math.ceil(HEIGHT / 2);

function getPixel(x: number, y: number): boolean {
  if (y >= HEIGHT) return false;
  const byteIndex = y * BYTES_PER_ROW + Math.floor(x / 8);
  const bitIndex = x % 8;
  const byte = BITS[byteIndex];
  return byte !== undefined && ((byte >> bitIndex) & 1) === 0;
}

function getChar(x: number, row: number): string {
  const upper = getPixel(x, row * 2);
  const lower = getPixel(x, row * 2 + 1);
  if (upper && lower) return "█";
  if (upper) return "▀";
  if (lower) return "▄";
  return " ";
}

function buildFinalGrid(): string[][] {
  const grid: string[][] = [];
  for (let row = 0; row < DISPLAY_HEIGHT; row++) {
    const line: string[] = [];
    for (let x = 0; x < WIDTH; x++) {
      line.push(getChar(x, row));
    }
    grid.push(line);
  }
  return grid;
}

export class ArminComponent implements Component {
  private readonly finalGrid: string[][];
  private cachedLines: string[] = [];
  private cachedWidth = -1;

  constructor(_ui: TUI) {
    this.finalGrid = buildFinalGrid();
  }

  invalidate(): void {
    this.cachedWidth = -1;
  }

  render(width: number): string[] {
    if (width === this.cachedWidth) {
      return this.cachedLines;
    }

    const padding = 1;
    const availableWidth = width - padding;

    this.cachedLines = this.finalGrid.map((row) => {
      const clipped = row.slice(0, availableWidth).join("");
      const padRight = Math.max(0, width - padding - clipped.length);
      return ` ${theme.fg("accent", clipped)}${" ".repeat(padRight)}`;
    });

    const message = "ARMIN SAYS HI";
    const msgPadRight = Math.max(0, width - padding - message.length);
    this.cachedLines.push(` ${theme.fg("accent", message)}${" ".repeat(msgPadRight)}`);
    this.cachedWidth = width;
    return this.cachedLines;
  }
}
