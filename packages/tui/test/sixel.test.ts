import assert from "node:assert";
import { deflateSync } from "node:zlib";
import { describe, it } from "node:test";
import { encodePngAsSixel } from "../src/sixel.ts";
import {
  renderImage,
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
} from "../src/terminal-image.ts";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(type: Buffer, data: Buffer): number {
  let crc = 0xffffffff;
  for (const part of [type, data]) {
    for (const byte of part) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(name: string, data: Buffer): Buffer {
  const type = Buffer.from(name, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(type, data));
  return Buffer.concat([length, type, data, checksum]);
}

function rgbaPng(width: number, height: number, rows: readonly Buffer[]): string {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.concat(rows.map((row) => Buffer.concat([Buffer.from([0]), row])));
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

void describe("PNG to Sixel encoder", () => {
  void it("emits deterministic raster, palette, transparency, and bit planes", () => {
    const png = rgbaPng(2, 2, [
      Buffer.from([255, 0, 0, 255, 0, 255, 0, 255]),
      Buffer.from([0, 0, 255, 255, 255, 255, 255, 0]),
    ]);

    assert.strictEqual(
      encodePngAsSixel(png, { widthPx: 2, heightPx: 2 }),
      '\x1bPq"1;1;2;2#5;2;0;0;100#30;2;0;100;0#180;2;100;0;0#5A$#30?@$#180@\x1b\\',
    );
  });

  void it("scales with nearest-neighbour sampling and compresses repeated Sixels", () => {
    const pixel = Buffer.from([255, 0, 0, 255]);
    const png = rgbaPng(1, 1, [pixel]);

    assert.strictEqual(
      encodePngAsSixel(png, { widthPx: 8, heightPx: 6 }),
      '\x1bPq"1;1;8;6#180;2;100;0;0#180!8~\x1b\\',
    );
  });

  void it("rejects corrupt PNG data and targets outside the allocation bound", () => {
    const png = rgbaPng(1, 1, [Buffer.from([255, 0, 0, 255])]);
    const corrupt = Buffer.from(png, "base64");
    corrupt[corrupt.length - 5] ^= 1;

    assert.strictEqual(
      encodePngAsSixel(corrupt.toString("base64"), { widthPx: 1, heightPx: 1 }),
      null,
    );
    assert.strictEqual(encodePngAsSixel(png, { widthPx: 1025, heightPx: 1 }), null);
    assert.strictEqual(encodePngAsSixel(png, { widthPx: 1024, heightPx: 1025 }), null);
  });

  void it("integrates only when Sixel is selected and keeps the reserved row count", () => {
    const png = rgbaPng(1, 1, [Buffer.from([255, 0, 0, 255])]);
    setCapabilities({ images: "sixel", trueColor: true, hyperlinks: false });
    setCellDimensions({ widthPx: 1, heightPx: 1 });
    try {
      const result = renderImage(
        png,
        { widthPx: 1, heightPx: 1 },
        { maxWidthCells: 2, maxHeightCells: 2 },
      );
      assert.ok(result);
      assert.strictEqual(result.rows, 2);
      assert.ok(result.sequence.startsWith('\x1bPq"1;1;2;2'));
      assert.ok(result.sequence.endsWith("\x1b\\"));

      setCapabilities({ images: null, trueColor: false, hyperlinks: false });
      assert.strictEqual(renderImage(png, { widthPx: 1, heightPx: 1 }), null);
    } finally {
      resetCapabilitiesCache();
      setCellDimensions({ widthPx: 9, heightPx: 18 });
    }
  });
});
