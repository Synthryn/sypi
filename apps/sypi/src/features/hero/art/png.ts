import { crc32, deflateSync, inflateSync } from "node:zlib";

/** An 8-bit indexed picture: `palette` holds r, g, b, a per entry; `pixels` one palette index per pixel. */
export interface Indexed {
  readonly width: number;
  readonly height: number;
  readonly palette: Uint8Array;
  readonly pixels: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** The Paeth predictor of PNG filter type 4. */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Reads an 8-bit, non-interlaced indexed PNG (the only form the shipped artwork has). */
export function decodeIndexed(png: Buffer): Indexed {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG");
  let width = 0;
  let height = 0;
  let palette: Uint8Array = new Uint8Array(0);
  let alpha: Uint8Array = new Uint8Array(0);
  const data: Buffer[] = [];
  for (let at = 8; at + 8 <= png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("ascii", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[9] !== 3 || body[12] !== 0) throw new Error("not 8-bit indexed");
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") alpha = body;
    else if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (width + 1)] ?? 0;
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const left = x > 0 ? (pixels[at - 1] ?? 0) : 0;
      const up = y > 0 ? (pixels[at - width] ?? 0) : 0;
      const corner = x > 0 && y > 0 ? (pixels[at - width - 1] ?? 0) : 0;
      const value = raw[y * (width + 1) + 1 + x] ?? 0;
      const base = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : 0;
      pixels[at] = (value + (filter === 4 ? paeth(left, up, corner) : base)) & 255;
    }
  }
  const entries = palette.length / 3;
  const rgba = new Uint8Array(entries * 4);
  for (let i = 0; i < entries; i++) {
    rgba.set(palette.subarray(i * 3, i * 3 + 3), i * 4);
    rgba[i * 4 + 3] = alpha[i] ?? 255;
  }
  return { width, height, palette: rgba, pixels };
}

/** The PNG of `picture` as base64; only the palette differs between tints, so this is cheap to repeat. */
export function encodeIndexed(picture: Indexed): string {
  const entries = picture.palette.length / 4;
  const head = Buffer.alloc(13);
  head.writeUInt32BE(picture.width, 0);
  head.writeUInt32BE(picture.height, 4);
  head.set([8, 3, 0, 0, 0], 8);
  const rgb = Buffer.alloc(entries * 3);
  const alpha = Buffer.alloc(entries);
  for (let i = 0; i < entries; i++) {
    rgb.set(picture.palette.subarray(i * 4, i * 4 + 3), i * 3);
    alpha[i] = picture.palette[i * 4 + 3] ?? 255;
  }
  const rows = Buffer.alloc((picture.width + 1) * picture.height);
  for (let y = 0; y < picture.height; y++) {
    rows.set(
      picture.pixels.subarray(y * picture.width, (y + 1) * picture.width),
      y * (picture.width + 1) + 1,
    );
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", head),
    chunk("PLTE", rgb),
    chunk("tRNS", alpha),
    chunk("IDAT", deflateSync(rows, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}
