import { Canvas } from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import type { Palette } from "../../../../../../packages/plugin-sdk/src/draw/hex.ts";

export interface Look {
  readonly palette: Palette;
  /** Drawing units per font pixel. */
  readonly textSize: number;
  /** Drawing units that fit across the picture at full size; a longer left-to-right flow wraps. */
  readonly wrapWidth?: number;
}

/** A diagram laid out: its size in drawing units and how to paint it. */
export interface Scene {
  readonly width: number;
  readonly height: number;
  paint(canvas: Canvas): void;
}

interface Picture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}

/** A picture shrunk below this share of its natural size cannot be read; its source is shown instead. */
export const MIN_SCALE = 0.5;

/** How much of its natural size a picture `width` x `height` keeps inside the pixel limits. */
export const fitFactor = (
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): number => Math.min(1, maxWidth / width, maxHeight / height);

/** Why a picture shrunk to `fit` is not shown. */
export const tooLarge = (fit: number): string =>
  `too large to read here (it would be shrunk to ${Math.round(fit * 100)}% of its size)`;

/**
 * Paints `scene` at `pixelsPerUnit`, or smaller when the result would pass `maxWidth` x `maxHeight`
 * pixels, so the whole diagram always fits.
 */
export function draw(
  scene: Scene,
  look: Look,
  pixelsPerUnit: number,
  maxWidth: number,
  maxHeight: number,
): Picture {
  const fit = fitFactor(
    scene.width * pixelsPerUnit,
    scene.height * pixelsPerUnit,
    maxWidth,
    maxHeight,
  );
  const canvas = new Canvas(scene, pixelsPerUnit * fit, look.palette.canvas);
  scene.paint(canvas);
  return { png: canvas.png(), width: canvas.width, height: canvas.height };
}
