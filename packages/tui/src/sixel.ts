import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_PIXELS = 4 * 1024 * 1024;
const MAX_TARGET_DIMENSION = 1024;
const MAX_TARGET_PIXELS = 1024 * 1024;
const MAX_SIXEL_BYTES = 8 * 1024 * 1024;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc >>> 0;
});

interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly colorType: 0 | 2 | 3 | 4 | 6;
  readonly bytesPerPixel: number;
  readonly pixels: Uint8Array;
  readonly palette?: Uint8Array;
  readonly transparency?: Uint8Array;
}

export interface SixelSize {
  readonly widthPx: number;
  readonly heightPx: number;
}

class BoundedOutput {
  private readonly parts: string[] = [];
  private length = 0;

  append(value: string): boolean {
    this.length += value.length;
    if (this.length > MAX_SIXEL_BYTES) return false;
    this.parts.push(value);
    return true;
  }

  toString(): string {
    return this.parts.join("");
  }
}

function crc32(type: Buffer, data: Buffer): number {
  let crc = 0xffffffff;
  for (const part of [type, data]) {
    for (const byte of part) {
      crc = (crc >>> 8) ^ (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function paeth(left: number, above: number, upperLeft: number): number {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

function unfilter(
  inflated: Uint8Array,
  height: number,
  rowBytes: number,
  bytesPerPixel: number,
): Uint8Array | null {
  const pixels = Buffer.alloc(rowBytes * height);
  let sourceOffset = 0;
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[sourceOffset];
    if (filter === undefined || filter > 4) return null;
    sourceOffset += 1;
    const rowOffset = row * rowBytes;
    const previousOffset = rowOffset - rowBytes;
    for (let column = 0; column < rowBytes; column += 1) {
      const encoded = inflated[sourceOffset + column];
      if (encoded === undefined) return null;
      const left = column >= bytesPerPixel ? (pixels[rowOffset + column - bytesPerPixel] ?? 0) : 0;
      const above = row > 0 ? (pixels[previousOffset + column] ?? 0) : 0;
      const upperLeft =
        row > 0 && column >= bytesPerPixel
          ? (pixels[previousOffset + column - bytesPerPixel] ?? 0)
          : 0;
      const predictor =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? above
              : filter === 3
                ? Math.floor((left + above) / 2)
                : paeth(left, above, upperLeft);
      pixels[rowOffset + column] = (encoded + predictor) & 0xff;
    }
    sourceOffset += rowBytes;
  }
  return pixels;
}

function readUInt16BE(data: Uint8Array, offset: number): number {
  return (data[offset] ?? 0) * 0x100 + (data[offset + 1] ?? 0);
}

function decodePng(base64Data: string): DecodedPng | null {
  if (base64Data.length > Math.ceil((MAX_PNG_BYTES * 4) / 3) + 4) return null;
  const compact = base64Data.replace(/\s/gu, "");
  if (compact.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(compact)) return null;
  const source = Buffer.from(compact, "base64");
  if (source.length > MAX_PNG_BYTES || !source.subarray(0, 8).equals(PNG_SIGNATURE)) return null;

  let offset = 8;
  let width: number | undefined;
  let height: number | undefined;
  let colorType: DecodedPng["colorType"] | undefined;
  let bytesPerPixel: number | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const imageData: Uint8Array[] = [];
  let imageBytes = 0;
  let ended = false;

  while (offset + 12 <= source.length) {
    const length = source.readUInt32BE(offset);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > source.length) return null;
    const type = source.subarray(offset + 4, offset + 8);
    const data = source.subarray(offset + 8, offset + 8 + length);
    if (source.readUInt32BE(offset + 8 + length) !== crc32(type, data)) return null;
    const name = type.toString("ascii");

    if (name === "IHDR") {
      if (width !== undefined || length !== 13 || offset !== 8) return null;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      const kind = data[9];
      if (
        depth !== 8 ||
        (kind !== 0 && kind !== 2 && kind !== 3 && kind !== 4 && kind !== 6) ||
        data[10] !== 0 ||
        data[11] !== 0 ||
        data[12] !== 0
      ) {
        return null;
      }
      if (width === 0 || height === 0 || width * height > MAX_SOURCE_PIXELS) return null;
      colorType = kind;
      bytesPerPixel = kind === 0 || kind === 3 ? 1 : kind === 2 ? 3 : kind === 4 ? 2 : 4;
    } else if (name === "PLTE") {
      if (palette !== undefined || length === 0 || length > 768 || length % 3 !== 0) return null;
      palette = Buffer.from(data);
    } else if (name === "tRNS") {
      if (transparency !== undefined) return null;
      transparency = Buffer.from(data);
    } else if (name === "IDAT") {
      if (width === undefined || ended) return null;
      imageBytes += length;
      if (imageBytes > MAX_PNG_BYTES) return null;
      imageData.push(Buffer.from(data));
    } else if (name === "IEND") {
      if (length !== 0 || imageData.length === 0) return null;
      ended = true;
      offset = chunkEnd;
      break;
    } else if (((type[0] ?? 0) & 0x20) === 0) {
      return null;
    }
    offset = chunkEnd;
  }

  if (
    !ended ||
    offset !== source.length ||
    width === undefined ||
    height === undefined ||
    colorType === undefined ||
    bytesPerPixel === undefined ||
    (colorType === 3 && palette === undefined)
  ) {
    return null;
  }
  if (
    transparency !== undefined &&
    ((colorType === 0 && transparency.length !== 2) ||
      (colorType === 2 && transparency.length !== 6) ||
      (colorType === 3 && transparency.length > (palette?.length ?? 0) / 3) ||
      colorType === 4 ||
      colorType === 6)
  ) {
    return null;
  }

  const rowBytes = width * bytesPerPixel;
  const expectedBytes = height * (rowBytes + 1);
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(imageData), { maxOutputLength: expectedBytes });
  } catch {
    return null;
  }
  if (inflated.length !== expectedBytes) return null;
  const pixels = unfilter(inflated, height, rowBytes, bytesPerPixel);
  return pixels === null
    ? null
    : { width, height, colorType, bytesPerPixel, pixels, palette, transparency };
}

function paletteIndex(red: number, green: number, blue: number): number {
  const r = Math.round((red * 5) / 255);
  const g = Math.round((green * 5) / 255);
  const b = Math.round((blue * 5) / 255);
  return r * 36 + g * 6 + b;
}

function sourcePaletteIndex(image: DecodedPng, x: number, y: number): number {
  const offset = (y * image.width + x) * image.bytesPerPixel;
  const first = image.pixels[offset] ?? 0;
  if (image.colorType === 0) {
    const transparency = image.transparency;
    const transparent = transparency !== undefined && readUInt16BE(transparency, 0) === first;
    return transparent ? -1 : paletteIndex(first, first, first);
  }
  if (image.colorType === 2) {
    const red = first;
    const green = image.pixels[offset + 1] ?? 0;
    const blue = image.pixels[offset + 2] ?? 0;
    const transparency = image.transparency;
    const transparent =
      transparency !== undefined &&
      readUInt16BE(transparency, 0) === red &&
      readUInt16BE(transparency, 2) === green &&
      readUInt16BE(transparency, 4) === blue;
    return transparent ? -1 : paletteIndex(red, green, blue);
  }
  if (image.colorType === 3) {
    const paletteOffset = first * 3;
    if (image.palette === undefined || paletteOffset + 2 >= image.palette.length) return -1;
    if ((image.transparency?.[first] ?? 255) < 128) return -1;
    return paletteIndex(
      image.palette[paletteOffset] ?? 0,
      image.palette[paletteOffset + 1] ?? 0,
      image.palette[paletteOffset + 2] ?? 0,
    );
  }
  if (image.colorType === 4) {
    return (image.pixels[offset + 1] ?? 0) < 128 ? -1 : paletteIndex(first, first, first);
  }
  if ((image.pixels[offset + 3] ?? 0) < 128) return -1;
  return paletteIndex(first, image.pixels[offset + 1] ?? 0, image.pixels[offset + 2] ?? 0);
}

function appendRun(output: BoundedOutput, character: string, count: number): boolean {
  return output.append(count >= 4 ? `!${count}${character}` : character.repeat(count));
}

/** Encode one bounded 8-bit, non-interlaced PNG as a deterministic Sixel DCS sequence. */
export function encodePngAsSixel(base64Data: string, size: SixelSize): string | null {
  const width = Math.floor(size.widthPx);
  const height = Math.floor(size.heightPx);
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_TARGET_DIMENSION ||
    height > MAX_TARGET_DIMENSION ||
    width * height > MAX_TARGET_PIXELS
  ) {
    return null;
  }
  const image = decodePng(base64Data);
  if (image === null) return null;

  const raster = new Int16Array(width * height);
  raster.fill(-1);
  const palette = new Set<number>();
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(image.height - 1, Math.floor((y * image.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(image.width - 1, Math.floor((x * image.width) / width));
      const index = sourcePaletteIndex(image, sourceX, sourceY);
      raster[y * width + x] = index;
      if (index >= 0) palette.add(index);
    }
  }

  const colors = [...palette].toSorted((left, right) => left - right);
  const output = new BoundedOutput();
  if (!output.append(`\x1bPq"1;1;${width};${height}`)) return null;
  for (const color of colors) {
    const red = Math.floor(color / 36);
    const green = Math.floor((color % 36) / 6);
    const blue = color % 6;
    if (!output.append(`#${color};2;${red * 20};${green * 20};${blue * 20}`)) return null;
  }

  for (let band = 0; band < height; band += 6) {
    const bandColors = new Set<number>();
    for (let y = band; y < Math.min(height, band + 6); y += 1) {
      for (let x = 0; x < width; x += 1) {
        const color = raster[y * width + x];
        if (color !== undefined && color >= 0) bandColors.add(color);
      }
    }
    const ordered = Array.prototype.sort.call([...bandColors], (left, right) => left - right);
    for (const [colorIndex, color] of ordered.entries()) {
      if (!output.append(`#${color}`)) return null;
      let last = width - 1;
      while (last >= 0) {
        let mask = 0;
        for (let bit = 0; bit < 6 && band + bit < height; bit += 1) {
          if (raster[(band + bit) * width + last] === color) mask |= 1 << bit;
        }
        if (mask !== 0) break;
        last -= 1;
      }
      let runCharacter = "";
      let runLength = 0;
      for (let x = 0; x <= last; x += 1) {
        let mask = 0;
        for (let bit = 0; bit < 6 && band + bit < height; bit += 1) {
          if (raster[(band + bit) * width + x] === color) mask |= 1 << bit;
        }
        const character = String.fromCharCode(0x3f + mask);
        if (character === runCharacter) runLength += 1;
        else {
          if (runLength > 0 && !appendRun(output, runCharacter, runLength)) return null;
          runCharacter = character;
          runLength = 1;
        }
      }
      if (runLength > 0 && !appendRun(output, runCharacter, runLength)) return null;
      if (colorIndex + 1 < ordered.length && !output.append("$")) return null;
    }
    if (band + 6 < height && !output.append("-")) return null;
  }
  return output.append("\x1b\\") ? output.toString() : null;
}
