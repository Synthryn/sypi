import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Format } from "./config.ts";

/** Names this plugin writes; the Discard button and the pruning only ever touch files like these. */
export const SHOT = /^shot-\d{8}-\d{6}-\d{3}(?:-\d+)?(?:-attach|-model)?\.(?:png|jpg)$/u;

const pad = (value: number) => String(value).padStart(2, "0");

/** A new `shot-YYYYMMDD-HHMMSS-mmm[-n].<ext>` path in `directory` that no earlier capture used or reserved. */
export function newPath(
  directory: string,
  format: Format,
  taken: Set<string>,
  now: Date = new Date(),
): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stem = `shot-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${String(now.getMilliseconds()).padStart(3, "0")}`;
  const existing = new Set(readdirSync(directory));
  for (let n = 1; ; n += 1) {
    const name = `${stem}${n === 1 ? "" : `-${n}`}.${format}`;
    const path = join(directory, name);
    if (existing.has(name) || taken.has(path)) continue;
    taken.add(path);
    return path;
  }
}

/** The smaller copy made for `name` (a capture's file name). */
export const attachNameOf = (name: string): string =>
  name.replace(/\.(?:png|jpg)$/u, "-attach.jpg");

/** The copy made for `name` to return to the model. */
export const modelNameOf = (name: string): string => name.replace(/\.(?:png|jpg)$/u, "-model.jpg");

/** Deletes a capture and its smaller copies. */
export function discard(directory: string, name: string): void {
  rmSync(join(directory, name), { force: true });
  rmSync(join(directory, attachNameOf(name)), { force: true });
  rmSync(join(directory, modelNameOf(name)), { force: true });
}

/** Deletes all but the newest `keep` captures (names sort by time); the one in `except` stays regardless. */
export function prune(directory: string, keep: number, except: string): number {
  const names = readdirSync(directory)
    .filter((name) => SHOT.test(name) && !/-(?:attach|model)\./u.test(name))
    .toSorted((a, b) => (a < b ? 1 : -1));
  const doomed = names.slice(keep).filter((name) => join(directory, name) !== except);
  for (const name of doomed) discard(directory, name);
  return doomed.length;
}

/** Width and height read from a PNG or JPEG header; undefined when the bytes are neither. */
export function dimensions(path: string): { width: number; height: number } | undefined {
  const bytes = readFileSync(path);
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    // Start-of-frame markers (not DHT, JPG, DAC) carry the size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return undefined;
}

/** The picture's type from its first bytes: only PNG and JPEG are ever written here. */
export const mimeOf = (bytes: Buffer): "image/png" | "image/jpeg" | undefined =>
  bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47
    ? "image/png"
    : bytes[0] === 0xff && bytes[1] === 0xd8
      ? "image/jpeg"
      : undefined;

export const sizeOf = (path: string): number => statSync(path).size;

export function kilobytes(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
