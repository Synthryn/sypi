import { Canvas } from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import type { Palette } from "../../../../../../packages/plugin-sdk/src/draw/hex.ts";

/** What a drawing is drawn with. */
export interface Look {
  readonly palette: Palette;
  /** Drawing units per font pixel. */
  readonly textSize: number;
}

/** A diagram laid out: its size in drawing units and how to paint it. */
export interface Scene {
  readonly width: number;
  readonly height: number;
  paint(canvas: Canvas): void;
}

export interface Picture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}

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
  const fit = Math.min(
    1,
    maxWidth / (scene.width * pixelsPerUnit),
    maxHeight / (scene.height * pixelsPerUnit),
  );
  const canvas = new Canvas(scene, pixelsPerUnit * fit, look.palette.canvas);
  scene.paint(canvas);
  return { png: canvas.png(), width: canvas.width, height: canvas.height };
}
