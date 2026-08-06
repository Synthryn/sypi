/**
 * The Synthryn gem mark. On terminals with image support the PNG mark is
 * drawn through the terminal image protocol; everywhere else a crisp 6-facet
 * ASCII gem (the same silhouette, in the brand palette when truecolor/256
 * color is available) stands in, so the brand moment never depends on image
 * support. `renderGemMark` is the shared entry point for surfaces that want
 * the mark inline (startup, home, `/new`); `SynthrynLogoComponent` wraps it
 * with per-width caching for components.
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
} from "@synthryn/sypi-tui";
import { getSynthrynLogoPng, type SynthrynLogoImage } from "../assets/synthryn-logo.ts";
import { BRAND } from "../theme/fixed-palette.ts";

/** Widest the mark is drawn on a startup surface, in cells. */
const MAX_WIDTH_CELLS = 28;

/** Render the mark as text only; no terminal image protocol sequences. */
export interface GemMarkOptions {
  readonly textOnly?: boolean;
}

// ---------------------------------------------------------------------------
// ASCII gem
//
// Rasterized from the Synthryn mark (synthryn-mark.svg, 6 facets): top-left
// purple, top-right orange, mid-left deep indigo, mid-right purple,
// bottom-left lavender, bottom-right deep indigo. Each row is 22 cells of
// facet keys ("P" purple, "O" orange, "D" deep, "L" lavender, " " empty);
// colored terminals paint "█" in the facet hex, plain terminals use a density
// shade per facet so the facets stay distinguishable without color.
// ---------------------------------------------------------------------------

const GEM_WIDTH = 22;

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

type GemColorMode = "none" | "truecolor" | "256color";

/** Same precedence the theme uses, minus the 16-color path (brand hexes read poorly quantized). */
function gemColorMode(): GemColorMode {
  if (process.env["NO_COLOR"]) return "none";
  if (getCapabilities().trueColor) return "truecolor";
  return (process.env["TERM"] ?? "").includes("256color") ? "256color" : "none";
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

function coloredCell(hex: string, mode: Exclude<GemColorMode, "none">): string {
  const { r, g, b } = hexToRgb(hex);
  const code = mode === "truecolor" ? `38;2;${r};${g};${b}` : `38;5;${rgbTo256({ r, g, b })}`;
  return `\x1b[${code}m█\x1b[39m`;
}

function facetOf(key: string): GemFacet | undefined {
  if (key === "P" || key === "O" || key === "D" || key === "L") return key;
  return undefined;
}

/** The 22-cell gem centered in `columns`; empty when the surface is too narrow. */
function renderAsciiGem(columns: number): string[] {
  if (columns < GEM_WIDTH) return [];
  const mode = gemColorMode();
  const pad = " ".repeat(Math.max(0, Math.floor((columns - GEM_WIDTH) / 2)));
  return GEM_ROWS.map((row) => {
    const cells = [...row].map((key) => {
      const facet = facetOf(key);
      if (facet === undefined) return " ";
      if (mode === "none") return GEM_ASCII_SHADE[facet];
      return coloredCell(GEM_FACET_COLORS[facet], mode);
    });
    return pad + cells.join("");
  });
}

// ---------------------------------------------------------------------------
// PNG mark (terminal image protocol)
// ---------------------------------------------------------------------------

function cellSize(
  image: SynthrynLogoImage,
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
function renderImageMark(width: number): string[] | undefined {
  const image = getSynthrynLogoPng();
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
 * Render the Synthryn gem mark: PNG through the image protocol when the
 * terminal supports it, otherwise the ASCII gem. Empty only when the surface
 * is narrower than the mark. `textOnly` forces the ASCII path for surfaces
 * that should never emit image protocol sequences (for example an inline
 * transcript row).
 */
export function renderGemMark(width: number, options: GemMarkOptions = {}): string[] {
  const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  if (options.textOnly !== true) {
    const imageLines = renderImageMark(columns);
    if (imageLines !== undefined) return imageLines;
  }
  return renderAsciiGem(columns);
}

/** Cached wrapper around {@link renderGemMark} for components. */
export class SynthrynLogoComponent implements Component {
  private cachedLines?: string[];
  private cachedWidth?: number;

  invalidate(): void {
    this.cachedLines = undefined;
    this.cachedWidth = undefined;
  }

  render(width: number): string[] {
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    if (this.cachedLines !== undefined && this.cachedWidth === columns) {
      return this.cachedLines;
    }
    const lines = renderGemMark(columns);
    this.cachedLines = lines;
    this.cachedWidth = columns;
    return lines;
  }
}
