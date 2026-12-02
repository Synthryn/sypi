import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { testConfig } from "../../../../../../../apps/sypi/src/testing/settings.ts";
import { applyOverrides, buildCatalog } from "../../../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { Theme } from "../../../../../../../apps/sypi/src/theme/tokens.ts";
import { encodePng } from "../../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import type { Options } from "../../../../../../../apps/sypi/src/features/diagrams/engine/options.ts";
import type { Palette } from "../../../../../../../packages/plugin-sdk/src/draw/hex.ts";
import { palette } from "../../../../../../../apps/sypi/src/features/diagrams/engine/palette.ts";

const catalog = buildCatalog(builtinThemes());
/** A built-in theme, resolved as the client draws it. */
export const themeOf = (id: string): Theme => {
  const base = catalog.get(id);
  if (base === undefined) throw new Error(`no theme ${id}`);
  return applyOverrides(base, {});
};
export const paletteOf = (id: string): Palette => palette(themeOf(id));
/** The settings' defaults with `values` over them. */
export const optionsOf = (values: Record<string, unknown> = {}): Options =>
  testConfig({ diagrams: values }).diagrams;

export const scratch = (name: string) =>
  realpathSync(mkdtempSync(join(realpathSync(tmpdir()), `sypi-diagrams-${name}-`)));

export interface Decoded {
  readonly width: number;
  readonly height: number;
  /** RGBA, row-major. */
  readonly pixels: Uint8Array;
}

/** Decodes the PNGs this plugin writes: 8-bit RGBA with filter 0 on every row. */
export function decode(bytes: Uint8Array): Decoded {
  const buffer = Buffer.from(bytes);
  if (!buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    throw new Error("not a PNG");
  let at = 8;
  let width = 0;
  let height = 0;
  const parts: Buffer[] = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at);
    const kind = buffer.toString("latin1", at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[9] !== 6) throw new Error("not 8-bit RGBA");
    } else if (kind === "IDAT") parts.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    if (raw[y * (width * 4 + 1)] !== 0) throw new Error("unexpected row filter");
    pixels.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
  }
  return { width, height, pixels };
}

export const pixel = (image: Decoded, x: number, y: number): [number, number, number, number] => {
  const i = (y * image.width + x) * 4;
  return [
    image.pixels[i] ?? 0,
    image.pixels[i + 1] ?? 0,
    image.pixels[i + 2] ?? 0,
    image.pixels[i + 3] ?? 0,
  ];
};

/** The colour that most of the picture's pixels have. */
export function dominant(image: Decoded): string {
  const counts = new Map<string, number>();
  for (let i = 0; i < image.pixels.length; i += 4) {
    const key = `${image.pixels[i]},${image.pixels[i + 1]},${image.pixels[i + 2]},${image.pixels[i + 3]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** How many pixels are (nearly) `rgb`: a way to ask whether a colour was drawn at all. */
export function count(image: Decoded, rgb: readonly [number, number, number], slack = 6): number {
  let n = 0;
  for (let i = 0; i < image.pixels.length; i += 4)
    if (
      Math.abs((image.pixels[i] ?? 0) - rgb[0]) <= slack &&
      Math.abs((image.pixels[i + 1] ?? 0) - rgb[1]) <= slack &&
      Math.abs((image.pixels[i + 2] ?? 0) - rgb[2]) <= slack &&
      (image.pixels[i + 3] ?? 0) > 200
    )
      n += 1;
  return n;
}

/** A program in `dir` that records how it was run and answers with `png`. */
export function fake(dir: string, name: string, body: string, png?: Buffer): string {
  mkdirSync(dir, { recursive: true });
  if (png) writeFileSync(join(dir, `${name}.png`), png);
  const file = join(dir, name);
  writeFileSync(
    file,
    `#!/usr/bin/env node\nconst fs = require("node:fs");\nconst dir = ${JSON.stringify(dir)}; const name = ${JSON.stringify(name)};\nconst calls = fs.existsSync(dir + "/" + name + ".calls") ? Number(fs.readFileSync(dir + "/" + name + ".calls", "utf8")) : 0;\nfs.writeFileSync(dir + "/" + name + ".calls", String(calls + 1));\nfs.writeFileSync(dir + "/" + name + ".args" + calls, JSON.stringify(process.argv.slice(2)));\nfs.writeFileSync(dir + "/" + name + ".env", process.env.PLANTUML_SECURITY_PROFILE || "");\n${body}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}
export const blank = (width: number, height: number) =>
  encodePng(width, height, new Uint8Array(width * height * 4).fill(200));
export const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");
