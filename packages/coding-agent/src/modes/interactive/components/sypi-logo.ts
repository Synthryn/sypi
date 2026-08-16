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
import { isNoColorEnabled } from "../theme/theme-palette.ts";

/** Widest the mark is drawn on a startup surface, in cells. */
const MAX_WIDTH_CELLS = 28;

// ---------------------------------------------------------------------------
// Terminal gem
//
// The fallback samples the canonical Synthryn SVG geometry at two vertical
// pixels per terminal cell. Upper-half blocks can carry separate foreground
// and background colours, preserving the facet edges instead of reducing the
// mark to a coarse full-cell silhouette.
// ---------------------------------------------------------------------------

const GEM_WIDTH = 28;
const GEM_HEIGHT = 16;
const GEM_SUBPIXEL_HEIGHT = GEM_HEIGHT * 2;
const GEM_GLINT_CENTER_COLUMN = Math.floor(GEM_WIDTH / 2);
const GEM_GLINT_CENTER_ROW = Math.floor(GEM_HEIGHT / 2);

type GemFacet = "P" | "O" | "D" | "L";
type GemPixel = GemFacet | undefined;

interface GemPoint {
  readonly x: number;
  readonly y: number;
}

interface GemTriangle {
  readonly facet: GemFacet;
  readonly points: readonly [GemPoint, GemPoint, GemPoint];
}

const TOP = { x: 0, y: -50 } as const;
const UPPER_LEFT = { x: -38, y: -18 } as const;
const UPPER_RIGHT = { x: 38, y: -18 } as const;
const CENTER = { x: 0, y: -5 } as const;
const LOWER_LEFT = { x: -50, y: 30 } as const;
const LOWER_RIGHT = { x: 50, y: 30 } as const;
const BOTTOM = { x: 0, y: 65 } as const;

const GEM_TRIANGLES: readonly GemTriangle[] = [
  { facet: "P", points: [TOP, UPPER_LEFT, CENTER] },
  { facet: "O", points: [TOP, UPPER_RIGHT, CENTER] },
  { facet: "D", points: [UPPER_LEFT, LOWER_LEFT, CENTER] },
  { facet: "P", points: [UPPER_RIGHT, LOWER_RIGHT, CENTER] },
  { facet: "L", points: [LOWER_LEFT, BOTTOM, CENTER] },
  { facet: "D", points: [LOWER_RIGHT, BOTTOM, CENTER] },
];

const GEM_BOUNDS = { left: -54, right: 54, top: -54, bottom: 69 } as const;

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

const GEM_FACET_ANSI16: Readonly<Record<GemFacet, { foreground: number; background: number }>> = {
  P: { foreground: 35, background: 45 },
  O: { foreground: 91, background: 101 },
  D: { foreground: 34, background: 44 },
  L: { foreground: 95, background: 105 },
};

function gemColorMode(): GemColorMode {
  if (isNoColorEnabled()) return "none";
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

function colorCode(
  facet: GemFacet,
  mode: Exclude<GemColorMode, "none">,
  layer: "foreground" | "background",
): string {
  if (mode === "16color") return String(GEM_FACET_ANSI16[facet][layer]);
  const { r, g, b } = hexToRgb(GEM_FACET_COLORS[facet]);
  const prefix = layer === "foreground" ? 38 : 48;
  return mode === "truecolor"
    ? `${prefix};2;${r};${g};${b}`
    : `${prefix};5;${rgbTo256({ r, g, b })}`;
}

function coloredCell(
  top: GemPixel,
  bottom: GemPixel,
  mode: Exclude<GemColorMode, "none">,
  highlighted: boolean,
): string {
  const facet = top ?? bottom;
  if (facet === undefined) return " ";
  if (highlighted) {
    return `\x1b[1m\x1b[${colorCode(facet, mode, "foreground")}m*\x1b[39;22m`;
  }
  const rendered = (() => {
    if (top === bottom) return `\x1b[${colorCode(facet, mode, "foreground")}m█\x1b[39m`;
    if (top === undefined) return `\x1b[${colorCode(facet, mode, "foreground")}m▄\x1b[39m`;
    if (bottom === undefined) return `\x1b[${colorCode(facet, mode, "foreground")}m▀\x1b[39m`;
    return `\x1b[${colorCode(top, mode, "foreground")}m\x1b[${colorCode(bottom, mode, "background")}m▀\x1b[39;49m`;
  })();
  return rendered;
}

function triangleSign(point: GemPoint, a: GemPoint, b: GemPoint): number {
  return (point.x - b.x) * (a.y - b.y) - (a.x - b.x) * (point.y - b.y);
}

function triangleContains(point: GemPoint, [a, b, c]: GemTriangle["points"]): boolean {
  const first = triangleSign(point, a, b);
  const second = triangleSign(point, b, c);
  const third = triangleSign(point, c, a);
  const hasNegative = first < 0 || second < 0 || third < 0;
  const hasPositive = first > 0 || second > 0 || third > 0;
  return !(hasNegative && hasPositive);
}

function sampleGem(column: number, row: number): GemPixel {
  const point = {
    x: GEM_BOUNDS.left + ((column + 0.5) * (GEM_BOUNDS.right - GEM_BOUNDS.left)) / GEM_WIDTH,
    y: GEM_BOUNDS.top + ((row + 0.5) * (GEM_BOUNDS.bottom - GEM_BOUNDS.top)) / GEM_SUBPIXEL_HEIGHT,
  };
  const triangle = GEM_TRIANGLES.find(({ points }) => triangleContains(point, points));
  if (triangle === undefined) return undefined;
  return triangle.facet;
}

const GEM_RASTER: ReadonlyArray<readonly GemPixel[]> = Array.from(
  { length: GEM_SUBPIXEL_HEIGHT },
  (_rowValue, row) =>
    Array.from({ length: GEM_WIDTH }, (_columnValue, column) => sampleGem(column, row)),
);

function uncoloredCell(top: GemPixel, bottom: GemPixel, highlighted: boolean): string {
  if (highlighted && (top !== undefined || bottom !== undefined)) return "*";
  if (top === undefined && bottom === undefined) return " ";
  if (top === bottom && top !== undefined) return GEM_ASCII_SHADE[top];
  if (top === undefined) return "▄";
  if (bottom === undefined) return "▀";
  return GEM_ASCII_SHADE[top];
}

function isGlintCell(column: number, row: number, frame: number | undefined): boolean {
  if (frame === undefined || frame <= 0 || frame >= 3) return false;
  const radius = frame === 1 ? 0 : 1;
  return (
    Math.abs(column - GEM_GLINT_CENTER_COLUMN) + Math.abs(row - GEM_GLINT_CENTER_ROW) <= radius
  );
}

/** The 28-cell gem in either a surface-width or fixed mark-width canvas. */
function renderTerminalGem(columns: number, frame?: number, centered = true): string[] {
  if (columns < GEM_WIDTH) return [];
  const mode = gemColorMode();
  const pad = centered ? " ".repeat(Math.max(0, Math.floor((columns - GEM_WIDTH) / 2))) : "";
  return Array.from({ length: GEM_HEIGHT }, (_rowValue, rowIndex) => {
    const topRow = GEM_RASTER[rowIndex * 2] ?? [];
    const bottomRow = GEM_RASTER[rowIndex * 2 + 1] ?? [];
    const cells = Array.from({ length: GEM_WIDTH }, (_columnValue, columnIndex) => {
      const top = topRow[columnIndex];
      const bottom = bottomRow[columnIndex];
      const highlighted = isGlintCell(columnIndex, rowIndex, frame);
      if (mode === "none") return uncoloredCell(top, bottom, highlighted);
      return coloredCell(top, bottom, mode, highlighted);
    });
    const line = pad + cells.join("");
    // Surface canvases avoid painting transparent cells. Fixed mark canvases
    // retain all 28 cells so a parent can center every raster row as one unit.
    return centered ? line.trimEnd() : line;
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
function renderImageMark(width: number, frame?: number, centered = true): string[] | undefined {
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
  const pad = centered ? " ".repeat(Math.max(0, Math.floor((width - size.columns) / 2))) : "";

  if (caps.images === "kitty") {
    return [pad + result.sequence, ...Array.from({ length: result.rows - 1 }, () => "")];
  }
  const rowOffset = result.rows - 1;
  const moveUp = rowOffset > 0 ? `\x1b[${rowOffset}A` : "";
  return [...Array.from({ length: rowOffset }, () => ""), pad + moveUp + result.sequence];
}

export type GemCanvas = "surface" | "mark";

/** Render the SyPi gem mark, with a terminal raster fallback for small hosts. */
export function renderGemMark(
  width: number,
  frame?: number,
  useImage = true,
  canvas: GemCanvas = "surface",
): string[] {
  const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const centered = canvas === "surface";
  const imageLines = useImage ? renderImageMark(columns, frame, centered) : undefined;
  if (imageLines !== undefined) return imageLines;
  return renderTerminalGem(columns, frame, centered);
}

export interface SyPiLogoOptions {
  /** Terminal surfaces opt out of image protocols for stable, seam-free output. */
  readonly useImage?: boolean;
  /** Use `mark` when the parent owns row centering for a fixed 28-cell canvas. */
  readonly canvas?: GemCanvas;
}

/** Cached wrapper around {@link renderGemMark} for components. */
export class SyPiLogoComponent implements Component {
  private readonly useImage: boolean;
  private readonly canvas: GemCanvas;
  private cachedLines?: string[];
  private cachedWidth?: number;
  private cachedFrame?: number;

  constructor(options: SyPiLogoOptions = {}) {
    this.useImage = options.useImage ?? true;
    this.canvas = options.canvas ?? "surface";
  }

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
    const lines = renderGemMark(columns, normalizedFrame, this.useImage, this.canvas);
    this.cachedLines = lines;
    this.cachedWidth = columns;
    this.cachedFrame = normalizedFrame;
    return lines;
  }
}
