/**
 * The Synthryn gem mark rendered through the terminal's image protocol. The
 * block is empty when the terminal has no image support or the mark is absent,
 * so the surrounding text brand stays the surface instead of a placeholder.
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

/** Widest the mark is drawn on a startup surface, in cells. */
const MAX_WIDTH_CELLS = 28;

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

export class SynthrynLogoComponent implements Component {
  private cachedLines?: string[];
  private cachedWidth?: number;
  private imageId?: number;

  invalidate(): void {
    this.cachedLines = undefined;
    this.cachedWidth = undefined;
  }

  render(width: number): string[] {
    if (this.cachedLines !== undefined && this.cachedWidth === width) {
      return this.cachedLines;
    }
    const lines = this.renderLines(width);
    this.cachedLines = lines;
    this.cachedWidth = width;
    return lines;
  }

  /** Empty unless the terminal can draw the mark; the caller keeps its text. */
  private renderLines(width: number): string[] {
    const image = getSynthrynLogoPng();
    const caps = getCapabilities();
    if (image === undefined || !caps.images) return [];

    const dimensions = getImageDimensions(image.base64, image.mimeType);
    if (dimensions === null) return [];

    const cells = getCellDimensions();
    const maxWidth = Math.max(1, Math.min(width - 2, MAX_WIDTH_CELLS));
    const defaultMaxHeight = Math.max(1, Math.ceil((maxWidth * cells.widthPx) / cells.heightPx));
    const size = cellSize(image, maxWidth, defaultMaxHeight);

    if (caps.images === "kitty" && this.imageId === undefined) {
      this.imageId = allocateImageId();
    }
    const result = renderImage(image.base64, dimensions, {
      maxWidthCells: maxWidth,
      maxHeightCells: defaultMaxHeight,
      imageId: this.imageId,
      moveCursor: false,
    });
    if (result === null) return [];
    if (result.imageId !== undefined) this.imageId = result.imageId;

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
}
