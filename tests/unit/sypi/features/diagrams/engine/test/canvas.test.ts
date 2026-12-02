import { describe, expect, it } from "vitest";
import {
  Canvas,
  ellipse,
  measure,
} from "../../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import { sequenceScene } from "../../../../../../../apps/sypi/src/features/diagrams/engine/sequence.ts";
import { parseSequence } from "../../../../../../../apps/sypi/src/features/diagrams/engine/sequence-parse.ts";
import { count, decode, paletteOf, pixel } from "./helpers.ts";

const look = { palette: paletteOf("synthryn"), textSize: 2 };
const paint = (width: number, height: number, draw: (canvas: Canvas) => void, unit = 1) => {
  const canvas = new Canvas({ width, height }, unit, "#000000");
  draw(canvas);
  return decode(canvas.png());
};
const white = [255, 255, 255] as const;

describe("canvas", () => {
  it("round-trips through a PNG with its background", () => {
    const image = paint(30, 20, () => undefined);
    expect([image.width, image.height]).toEqual([30, 20]);
    expect(pixel(image, 5, 5)).toEqual([0, 0, 0, 255]);
  });

  it("draws text inside the box measure() promises", () => {
    const text = "Hello, world";
    const size = measure(text, 2);
    const image = paint(200, 60, (canvas) => canvas.text(text, 10, 10, 2, { color: "#ffffff" }));
    let x0 = 999;
    let x1 = -1;
    let y0 = 999;
    let y1 = -1;
    for (let y = 0; y < image.height; y += 1)
      for (let x = 0; x < image.width; x += 1)
        if (pixel(image, x, y)[0] > 128) {
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
    expect(x0).toBeGreaterThanOrEqual(9);
    expect(x1).toBeLessThanOrEqual(10 + size.width);
    expect(y0).toBeGreaterThanOrEqual(8);
    expect(y1).toBeLessThanOrEqual(10 + size.height + 8);
    expect(count(image, white, 120)).toBeGreaterThan(100);
  });

  it("draws bigger text bigger and non-ASCII text as something visible", () => {
    expect(measure("abc", 4).width).toBe(2 * measure("abc", 2).width);
    const image = paint(80, 30, (canvas) => canvas.text("é→", 4, 4, 2, { color: "#ffffff" }));
    expect(count(image, white, 120)).toBeGreaterThan(30);
  });

  it("dashes a line: fewer pixels than the solid one, with gaps along it", () => {
    const solid = paint(100, 10, (canvas) =>
      canvas.line(
        [
          [0, 5],
          [100, 5],
        ],
        2,
        { color: "#ffffff" },
      ),
    );
    const dashed = paint(100, 10, (canvas) =>
      canvas.line(
        [
          [0, 5],
          [100, 5],
        ],
        2,
        { color: "#ffffff" },
        [6, 4],
      ),
    );
    expect(count(dashed, white)).toBeLessThan(count(solid, white) * 0.75);
    expect(count(dashed, white)).toBeGreaterThan(count(solid, white) * 0.4);
    const row = Array.from({ length: 100 }, (_, x) => pixel(dashed, x, 5)[0] > 128);
    expect(row.some((on, x) => on && !row[x + 1] && x < 99)).toBe(true);
  });

  it("strokes an ellipse with an even outline, thin ends included", () => {
    const outline = paint(120, 40, (canvas) =>
      canvas.shape(ellipse(60, 20, 55, 15), [5, 5, 115, 35], undefined, {
        paint: { color: "#ffffff" },
        width: 2,
      }),
    );
    const widthAt = (x: number) =>
      Array.from({ length: 40 }, (_, y) => pixel(outline, x, y)[0] / 255).reduce(
        (a, b) => a + b,
        0,
      );
    expect(widthAt(60)).toBeCloseTo(4, 0);
    expect(widthAt(8)).toBeLessThan(12);
  });

  it("scales drawing units to pixels", () => {
    expect(new Canvas({ width: 30, height: 20 }, 2.5, undefined).width).toBe(75);
    expect(
      pixel(
        paint(10, 10, () => undefined, 1),
        0,
        0,
      )[3],
    ).toBe(255);
    const clear = new Canvas({ width: 4, height: 4 }, 1, undefined);
    const { pixels } = decode(clear.png());
    expect(pixels.length).toBeGreaterThan(0);
    expect(pixels.every((value) => value === 0)).toBe(true);
  });
});

describe("sequence layout", () => {
  const widthOf = (source: string) => sequenceScene(parseSequence(source), look).width;

  it("widens the gap between lifelines for a longer message label", () => {
    const short = widthOf("sequenceDiagram\n A->>B: hi");
    const long = widthOf("sequenceDiagram\n A->>B: a much longer message label than before");
    expect(long).toBeGreaterThan(short + 200);
  });

  it("grows taller with each step and with notes", () => {
    const heightOf = (source: string) => sequenceScene(parseSequence(source), look).height;
    const one = heightOf("sequenceDiagram\n A->>B: hi");
    expect(heightOf("sequenceDiagram\n A->>B: hi\n B->>A: ok")).toBeGreaterThan(one + 30);
    expect(heightOf("sequenceDiagram\n A->>B: hi\n Note over A: n")).toBeGreaterThan(one + 20);
  });

  it("makes room beside the last lifeline for a self message and a right-hand note", () => {
    const plain = widthOf("sequenceDiagram\n A->>B: hi");
    expect(widthOf("sequenceDiagram\n A->>B: hi\n B->>B: think hard")).toBeGreaterThan(plain + 60);
    expect(
      widthOf("sequenceDiagram\n A->>B: hi\n Note right of B: remember this for later"),
    ).toBeGreaterThan(plain + 60);
  });
});
