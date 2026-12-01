import { deflateSync } from "node:zlib";
import { ADVANCE, drawable, EM, glyph, GLYPH_HEIGHT, LINE } from "./font.ts";
import { parseHex, type Rgb } from "./hex.ts";

export type Point = readonly [number, number];
/** Signed distance to a shape's outline in drawing units: negative inside. */
export type Distance = (x: number, y: number) => number;

export const box =
  (cx: number, cy: number, hw: number, hh: number, radius = 0): Distance =>
  (x, y) => {
    const r = Math.min(radius, hw, hh);
    const qx = Math.abs(x - cx) - hw + r;
    const qy = Math.abs(y - cy) - hh + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };

/** An ellipse; the distance is the usual first-order estimate, exact enough to stroke an outline. */
export const ellipse =
  (cx: number, cy: number, rx: number, ry: number): Distance =>
  (x, y) => {
    const k0 = Math.hypot((x - cx) / rx, (y - cy) / ry);
    const k1 = Math.hypot((x - cx) / (rx * rx), (y - cy) / (ry * ry));
    return k1 === 0 ? -Math.min(rx, ry) : (k0 * (k0 - 1)) / k1;
  };

/** Distance to a closed polygon, signed by even-odd containment. */
export function polygon(points: readonly Point[]): Distance {
  return (x, y) => {
    let best = Number.POSITIVE_INFINITY;
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const a = points[i];
      const b = points[j];
      if (a === undefined || b === undefined) continue;
      const [ax, ay] = a;
      const [bx, by] = b;
      const ex = bx - ax;
      const ey = by - ay;
      const t = Math.max(
        0,
        Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)),
      );
      best = Math.min(best, Math.hypot(x - ax - ex * t, y - ay - ey * t));
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside ? -best : best;
  };
}

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

export interface Paint {
  readonly color: string;
  /** 0-1; default 1. */
  readonly opacity?: number;
}

/** An RGBA picture drawn in drawing units; `unit` pixels make one unit. Edges are anti-aliased by distance. */
export class Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  readonly units: { readonly width: number; readonly height: number };
  readonly unit: number;

  constructor(
    units: { readonly width: number; readonly height: number },
    unit: number,
    background: string | undefined,
  ) {
    this.units = units;
    this.unit = unit;
    this.width = Math.max(1, Math.round(units.width * unit));
    this.height = Math.max(1, Math.round(units.height * unit));
    this.data = new Uint8Array(this.width * this.height * 4);
    if (background === undefined) return;
    const { rgb } = parseHex(background);
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = rgb[0];
      this.data[i + 1] = rgb[1];
      this.data[i + 2] = rgb[2];
      this.data[i + 3] = 255;
    }
  }

  /** `rgb` over the pixel at index `i` with `alpha` coverage. */
  private over(i: number, rgb: Rgb, alpha: number): void {
    if (alpha <= 0) return;
    const d = this.data;
    const below = (d[i + 3] ?? 0) / 255;
    const out = alpha + below * (1 - alpha);
    for (let c = 0; c < 3; c += 1)
      d[i + c] = Math.round(((rgb[c] ?? 0) * alpha + (d[i + c] ?? 0) * below * (1 - alpha)) / out);
    d[i + 3] = Math.round(out * 255);
  }

  /** Fills and/or outlines the shape `distance` inside the box (`x0`,`y0`)-(`x1`,`y1`), in drawing units. */
  shape(
    distance: Distance,
    area: readonly [number, number, number, number],
    fill: Paint | undefined,
    stroke?: { readonly paint: Paint; readonly width: number },
  ): void {
    const k = this.unit;
    const pad = ((stroke?.width ?? 0) / 2 + 1.5 / k) * k;
    const px0 = Math.max(0, Math.floor(area[0] * k - pad));
    const py0 = Math.max(0, Math.floor(area[1] * k - pad));
    const px1 = Math.min(this.width - 1, Math.ceil(area[2] * k + pad));
    const py1 = Math.min(this.height - 1, Math.ceil(area[3] * k + pad));
    const fillRgb = fill ? parseHex(fill.color).rgb : undefined;
    const strokeRgb = stroke ? parseHex(stroke.paint.color).rgb : undefined;
    for (let py = py0; py <= py1; py += 1)
      for (let px = px0; px <= px1; px += 1) {
        const d = distance((px + 0.5) / k, (py + 0.5) / k) * k;
        const i = (py * this.width + px) * 4;
        if (fillRgb && fill) this.over(i, fillRgb, clamp01(0.5 - d) * (fill.opacity ?? 1));
        if (strokeRgb && stroke)
          this.over(
            i,
            strokeRgb,
            clamp01(0.5 - (Math.abs(d) - (stroke.width * k) / 2)) * (stroke.paint.opacity ?? 1),
          );
      }
  }

  /** A polyline `width` units thick; `dash` is [on, off] in units for a dashed line. */
  line(
    points: readonly Point[],
    width: number,
    paint: Paint,
    dash?: readonly [number, number],
  ): void {
    const pieces = dash ? dashes(points, dash) : [points];
    for (const piece of pieces)
      for (let i = 1; i < piece.length; i += 1) {
        const a = piece[i - 1];
        const b = piece[i];
        if (a === undefined || b === undefined) continue;
        const ex = b[0] - a[0];
        const ey = b[1] - a[1];
        const length2 = ex * ex + ey * ey || 1;
        const distance: Distance = (x, y) => {
          const t = clamp01(((x - a[0]) * ex + (y - a[1]) * ey) / length2);
          return Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t) - width / 2;
        };
        this.shape(
          distance,
          [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])],
          paint,
        );
      }
  }

  /** A filled triangle whose tip is at `tip`, pointing along (`dx`,`dy`). */
  arrow(tip: Point, dx: number, dy: number, size: number, paint: Paint): void {
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;
    const base: Point = [tip[0] - ux * size, tip[1] - uy * size];
    const wing = size * 0.45;
    const triangle: Point[] = [
      tip,
      [base[0] - uy * wing, base[1] + ux * wing],
      [base[0] + uy * wing, base[1] - ux * wing],
    ];
    this.shape(
      polygon(triangle),
      [
        Math.min(...triangle.map((p) => p[0])),
        Math.min(...triangle.map((p) => p[1])),
        Math.max(...triangle.map((p) => p[0])),
        Math.max(...triangle.map((p) => p[1])),
      ],
      paint,
    );
  }

  /**
   * Text with its top-left corner at (`x`, `y`) (the top of capital letters); `size` is drawing units
   * per font pixel. Lines split at newlines.
   */
  text(
    text: string,
    x: number,
    y: number,
    size: number,
    paint: Paint,
    align: "left" | "center" | "right" = "left",
  ): void {
    const rgb = parseHex(paint.color).rgb;
    const k = this.unit;
    for (const [row, line] of drawable(text).split("\n").entries()) {
      const width = line.length * ADVANCE * size;
      const left = align === "left" ? x : align === "center" ? x - width / 2 : x - width;
      const baseline = Math.round((y + row * LINE * size + GLYPH_HEIGHT * size) * k);
      for (let column = 0; column < line.length; column += 1) {
        const char = line.charAt(column);
        const bitmap = glyph(char, EM * size * k);
        if (!bitmap) continue;
        const originX = Math.round((left + column * ADVANCE * size) * k) + bitmap.left;
        const originY = baseline - bitmap.top;
        for (let by = 0; by < bitmap.height; by += 1) {
          const py = originY + by;
          if (py < 0 || py >= this.height) continue;
          for (let bx = 0; bx < bitmap.width; bx += 1) {
            const px = originX + bx;
            const covered = bitmap.data[by * bitmap.width + bx] ?? 0;
            if (covered > 0 && px >= 0 && px < this.width)
              this.over((py * this.width + px) * 4, rgb, covered * (paint.opacity ?? 1));
          }
        }
      }
    }
  }

  /** The picture as a PNG file. */
  png(): Buffer {
    return encodePng(this.width, this.height, this.data);
  }
}

/** Width and height in drawing units of `text` at `size`. */
export function measure(text: string, size: number): { width: number; height: number } {
  const lines = drawable(text).split("\n");
  const longest = Math.max(...lines.map((line) => line.length));
  return {
    width: longest * ADVANCE * size,
    height: ((lines.length - 1) * LINE + GLYPH_HEIGHT) * size,
  };
}

/** Pieces of the polyline that are drawn when it alternates `on` and `off` units. */
function dashes(points: readonly Point[], [on, off]: readonly [number, number]): Point[][] {
  const out: Point[][] = [];
  let current: Point[] = [];
  let drawing = true;
  let left = on;
  for (let i = 1; i < points.length; i += 1) {
    let a = points[i - 1];
    const b = points[i];
    if (a === undefined || b === undefined) continue;
    let remaining = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (drawing && current.length === 0) current.push(a);
    while (remaining > left) {
      const t = left / remaining;
      const cut: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      remaining -= left;
      a = cut;
      if (drawing) {
        current.push(cut);
        out.push(current);
        current = [];
      } else current = [cut];
      drawing = !drawing;
      left = drawing ? on : off;
    }
    left -= remaining;
    if (drawing) current.push(b);
  }
  if (current.length > 1) out.push(current);
  return out;
}

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function chunk(kind: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(kind, 4, "latin1");
  out.set(body, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + body.length; i += 1)
    crc = (CRC[(crc ^ (out[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + body.length);
  return out;
}

/** An 8-bit RGBA PNG. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
