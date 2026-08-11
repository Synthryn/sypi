/**
 * The SyPi gem mark. On terminals with image support the PNG mark is
 * drawn through the terminal image protocol; everywhere else a crisp 6-facet
 * terminal gem in the brand palette stands in, so the brand moment never
 * depends on image support. `renderGemMark` is the shared entry point for
 * surfaces that want the mark inline (startup, home, `/new`);
 * `SyPiLogoComponent` wraps it with per-width caching for components.
 *
 * Mirrors the TUI `Image` component's per-protocol line accounting so the
 * differential renderer reserves the right rows.
 */
import {
  allocateImageId,
  type Component,
  getCapabilities,
  getCellDimensions,
  getImageDimensions,
  renderImage,
  type RenderContext,
} from "@synthryn/sypi-tui";
import { getSyPiLogoPng, type SyPiLogoImage } from "../assets/sypi-logo.ts";
import { BRAND } from "../theme/fixed-palette.ts";

/** Widest the mark is drawn on a startup surface, in cells. */
const MAX_WIDTH_CELLS = 28;

// ---------------------------------------------------------------------------
// ASCII gem
//
// Rasterized from the canonical Synthryn mark (6 facets): top-left indigo,
// top-right coral, mid-left ink, mid-right indigo, bottom-left mist,
// bottom-right ink. Each row is 22 cells of facet keys ("P" indigo,
// "O" coral, "D" ink, "L" mist, " " empty). ANSI-16 terminals use distinct
// brand-adjacent colors for the same facet assignments; NO_COLOR remains the
// explicit monochrome escape hatch.
// ---------------------------------------------------------------------------

const GEM_WIDTH = 22;
const GEM_HIGHLIGHT_WIDTH = 3;
const GEM_HIGHLIGHT_TRAVEL = GEM_WIDTH + GEM_HIGHLIGHT_WIDTH - 1;

const GEM_ROWS: readonly string[] = [
  "          PO          ",
  "       PPPPOOOO       ",
  "     PPPPPPOOOOOO     ",
  "   DPPPPPPPOOOOOOOP   ",
  "  DDDDDDDDPOPPPPPPPP  ",
  "  DDDDDDDLLDDPPPPPPP  ",
  " DDDDDLLLLLDDDDDPPPPP ",
  "DDDLLLLLLLLDDDDDDDDPPP",
  "LLLLLLLLLLLDDDDDDDDDDD",
  "   LLLLLLLLDDDDDDDD   ",
  "      LLLLLDDDDD      ",
  "         LLDD         ",
];

type GemFacet = "P" | "O" | "D" | "L";

const GEM_FACET_COLORS: Readonly<Record<GemFacet, string>> = {
  P: BRAND.violet,
  O: BRAND.terracotta,
  D: BRAND.ground,
  L: BRAND.violetLift,
};

/** Density shades keep the six facets readable when the terminal has no color. */
const GEM_ASCII_SHADE: Readonly<Record<GemFacet, string>> = {
  P: "%",
  O: "+",
  D: "#",
  L: ".",
};

type GemColorMode = "none" | "16color" | "truecolor" | "256color";

const GEM_FACET_ANSI16: Readonly<Record<GemFacet, number>> = {
  P: 35, // indigo -> magenta
  O: 91, // coral -> bright red
  D: 34, // ink -> blue
  L: 95, // mist -> bright magenta
};

function gemColorMode(): GemColorMode {
  if (process.env["NO_COLOR"]) return "none";
  const capabilities = getCapabilities();
  if (capabilities.trueColor) return "truecolor";
  const term = process.env["TERM"] ?? "";
  if (term.includes("256color")) return "256color";
  return term === "dumb" ? "none" : "16color";
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

// The 6x6x6 color cube channel values (indices 0-5)
const CUBE_VALUES = [0, 95, 135, 175, 215, 255] as const;

function nearestCubeIndex(value: number): number {
  let best = 0;
  let distance = Infinity;
  for (let index = 0; index < CUBE_VALUES.length; index += 1) {
    const step = CUBE_VALUES[index];
    if (step === undefined) continue;
    const delta = Math.abs(value - step);
    if (delta < distance) {
      distance = delta;
      best = index;
    }
  }
  return best;
}

function rgbTo256({ r, g, b }: { r: number; g: number; b: number }): number {
  return 16 + 36 * nearestCubeIndex(r) + 6 * nearestCubeIndex(g) + nearestCubeIndex(b);
}

function coloredCell(
  facet: GemFacet,
  hex: string,
  mode: Exclude<GemColorMode, "none">,
  highlighted: boolean,
): string {
  const code = (() => {
    if (mode === "16color") return String(GEM_FACET_ANSI16[facet]);
    const { r, g, b } = hexToRgb(hex);
    return mode === "truecolor" ? `38;2;${r};${g};${b}` : `38;5;${rgbTo256({ r, g, b })}`;
  })();
  // Keep the sweep legible when a terminal collapses inverse/bold styling.
  const cell = `\x1b[${code}m${highlighted ? "@" : "█"}\x1b[39m`;
  return highlighted ? `\x1b[7m\x1b[1m${cell}\x1b[22m\x1b[27m` : cell;
}

function facetOf(key: string): GemFacet | undefined {
  if (key === "P" || key === "O" || key === "D" || key === "L") return key;
  return undefined;
}

/** The 22-cell gem centered in `columns`; empty when the surface is too narrow. */
function renderAsciiGem(columns: number, frame?: number): string[] {
  if (columns < GEM_WIDTH) return [];
  const mode = gemColorMode();
  const pad = " ".repeat(Math.max(0, Math.floor((columns - GEM_WIDTH) / 2)));
  return GEM_ROWS.map((row, rowIndex) => {
    const cells = Array.from(row).map((key, columnIndex) => {
      const facet = facetOf(key);
      if (facet === undefined) return " ";
      const sweepStart = (() => {
        if (frame === undefined) return -GEM_HIGHLIGHT_WIDTH;
        const cycle = GEM_HIGHLIGHT_TRAVEL * 2;
        const phase = (frame + rowIndex * 2) % cycle;
        const distance = phase <= GEM_HIGHLIGHT_TRAVEL ? phase : cycle - phase;
        return distance - GEM_HIGHLIGHT_WIDTH;
      })();
      const highlighted =
        frame !== undefined &&
        columnIndex >= sweepStart &&
        columnIndex < sweepStart + GEM_HIGHLIGHT_WIDTH;
      if (mode === "none") return highlighted ? "@" : GEM_ASCII_SHADE[facet];
      return coloredCell(facet, GEM_FACET_COLORS[facet], mode, highlighted);
    });
    return pad + cells.join("");
  });
}

function cellSize(
  image: SyPiLogoImage,
  maxWidthCells: number,
  maxHeightCells: number,
): { columns: number; rows: number } {
  const dimensions = getImageDimensions(image.base64, image.mimeType);
  if (dimensions === null) return { columns: 1, rows: 1 };
  const { widthPx, heightPx } = dimensions;
  const cells = getCellDimensions();
  const widthScale = (maxWidthCells * cells.widthPx) / widthPx;
  const heightScale = (maxHeightCells * cells.heightPx) / heightPx;
  const scale = Math.min(widthScale, heightScale);
  return {
    columns: Math.max(1, Math.min(maxWidthCells, Math.ceil((widthPx * scale) / cells.widthPx))),
    rows: Math.max(1, Math.min(maxHeightCells, Math.ceil((heightPx * scale) / cells.heightPx))),
  };
}

/** Shared across mark instances so the kitty protocol keeps one image id. */
let imageId: number | undefined;

/** The PNG mark through the terminal image protocol; undefined when unsupported. */
function renderImageMark(width: number, frame?: number): string[] | undefined {
  // Image protocols cannot tint an individual cell, so live frames use the
  // equivalent ASCII mark and return to the static asset when settled.
  if (frame !== undefined) return undefined;
  const image = getSyPiLogoPng();
  const caps = getCapabilities();
  if (image === undefined || !caps.images) return undefined;

  const dimensions = getImageDimensions(image.base64, image.mimeType);
  if (dimensions === null) return undefined;

  const cells = getCellDimensions();
  const maxWidth = Math.max(1, Math.min(width - 2, MAX_WIDTH_CELLS));
  const defaultMaxHeight = Math.max(1, Math.ceil((maxWidth * cells.widthPx) / cells.heightPx));
  const size = cellSize(image, maxWidth, defaultMaxHeight);

  if (caps.images === "kitty" && imageId === undefined) {
    imageId = allocateImageId();
  }
  const result = renderImage(image.base64, dimensions, {
    maxWidthCells: maxWidth,
    maxHeightCells: defaultMaxHeight,
    imageId,
    moveCursor: false,
  });
  if (result === null) return undefined;
  if (result.imageId !== undefined) imageId = result.imageId;

  // Centering shifts the cursor before the protocol sequence; trailing
  // padding would paint text over the composited mark, so it is omitted.
  const pad = " ".repeat(Math.max(0, Math.floor((width - size.columns) / 2)));

  if (caps.images === "kitty") {
    return [pad + result.sequence, ...Array.from({ length: result.rows - 1 }, () => "")];
  }
  const rowOffset = result.rows - 1;
  const moveUp = rowOffset > 0 ? `\x1b[${rowOffset}A` : "";
  return [...Array.from({ length: rowOffset }, () => ""), pad + moveUp + result.sequence];
}

/**
 * Render the SyPi gem mark: PNG through the image protocol when the
 * terminal supports it, otherwise the ASCII gem. Empty only when the surface
 * is narrower than the mark.
 */
export function renderGemMark(width: number, frame?: number): string[] {
  const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const imageLines = renderImageMark(columns, frame);
  if (imageLines !== undefined) return imageLines;
  return renderAsciiGem(columns, frame);
}

/** Cached wrapper around {@link renderGemMark} for components. */
export class SyPiLogoComponent implements Component {
  private cachedLines?: string[];
  private cachedWidth?: number;
  private cachedFrame?: number;

  invalidate(): void {
    this.cachedLines = undefined;
    this.cachedWidth = undefined;
    this.cachedFrame = undefined;
  }

  render(width: number, contextOrFrame?: RenderContext | number): string[] {
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const frame = typeof contextOrFrame === "number" ? contextOrFrame : undefined;
    const normalizedFrame =
      typeof frame === "number" && Number.isFinite(frame) ? Math.floor(frame) : undefined;
    if (
      this.cachedLines !== undefined &&
      this.cachedWidth === columns &&
      this.cachedFrame === normalizedFrame
    ) {
      return this.cachedLines;
    }
    const lines = renderGemMark(columns, normalizedFrame);
    this.cachedLines = lines;
    this.cachedWidth = columns;
    this.cachedFrame = normalizedFrame;
    return lines;
  }
}
