import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { parsePastedPaths } from "@synthryn/sytui";

/** A picture ready to attach or draw: the bytes as base64 and what was read from their header. */
export interface ImageData {
  readonly name: string;
  readonly mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  /** Standard base64 of the file. */
  readonly data: string;
  readonly bytes: number;
  /** Pixels; absent when the header does not say (WebP). */
  readonly width?: number;
  readonly height?: number;
}

type Header = Pick<ImageData, "mimeType" | "width" | "height">;

const u16 = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u32 = (b: Uint8Array, at: number): number => u16(b, at) * 65536 + u16(b, at + 2);
const ascii = (b: Uint8Array, at: number, length: number): string =>
  String.fromCharCode(...b.subarray(at, at + length));

function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: u16(bytes, at + 5), width: u16(bytes, at + 7) };
    at += 2 + u16(bytes, at + 2);
  }
  return undefined;
}

export function sniff(bytes: Uint8Array): Header | undefined {
  if (bytes.length >= 24 && ascii(bytes, 1, 3) === "PNG" && bytes[0] === 0x89)
    return { mimeType: "image/png", width: u32(bytes, 16), height: u32(bytes, 20) };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const size = jpegSize(bytes);
    return size === undefined ? { mimeType: "image/jpeg" } : { mimeType: "image/jpeg", ...size };
  }
  if (ascii(bytes, 0, 3) === "GIF" && bytes.length >= 10)
    return {
      mimeType: "image/gif",
      width: (bytes[6] ?? 0) | ((bytes[7] ?? 0) << 8),
      height: (bytes[8] ?? 0) | ((bytes[9] ?? 0) << 8),
    };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP")
    return { mimeType: "image/webp" };
  return undefined;
}

/** Shrinks `bytes` so its longest side is `side` pixels, as a JPEG of `quality`; `undefined` when it cannot. */
export type Shrinker = (
  bytes: Uint8Array,
  side: number,
  quality: number,
) => Promise<Uint8Array | undefined>;

/**
 * The longest side a shrunk copy of `bytes` should have, or `undefined` when it is fine as it is:
 * its pixels are over `maxSide`, or its file is over `maxBytes` (the side is then kept where it is
 * known, so only the encoding changes).
 */
export function shrinkSide(
  bytes: Uint8Array,
  maxSide: number,
  maxBytes: number,
): number | undefined {
  const header = sniff(bytes);
  if (header === undefined) return undefined;
  const longest = Math.max(header.width ?? 0, header.height ?? 0);
  if (longest > maxSide) return maxSide;
  return bytes.length > maxBytes ? Math.min(maxSide, longest === 0 ? maxSide : longest) : undefined;
}

export const jpegName = (name: string): string => `${name.replace(/\.[^./]+$/u, "")}.jpg`;

export type Described =
  | { readonly ok: true; readonly image: ImageData }
  | { readonly ok: false; readonly reason: "unsupported" | "too-large" };

/** The one check every source of image bytes goes through: signature and size limit. */
export function describeImage(name: string, bytes: Uint8Array, maxBytes: number): Described {
  const header = sniff(bytes);
  if (header === undefined) return { ok: false, reason: "unsupported" };
  if (bytes.length > maxBytes) return { ok: false, reason: "too-large" };
  return {
    ok: true,
    image: { name, bytes: bytes.length, data: Buffer.from(bytes).toString("base64"), ...header },
  };
}

/** The extension list setting (`png jpg ...`) as a lower-case set. */
export const extensionSet = (setting: string): ReadonlySet<string> =>
  new Set(
    setting
      .toLowerCase()
      .split(/[\s,]+/u)
      .filter(Boolean),
  );

export function isImagePath(path: string, extensions: ReadonlySet<string>): boolean {
  const dot = path.lastIndexOf(".");
  return dot > 0 && extensions.has(path.slice(dot + 1).toLowerCase());
}

/** No `//host` (opening one contacts the host on Windows) and no direction character. */
const unsafe = (path: string): boolean =>
  path.startsWith("//") || /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(path);

/**
 * The files a paste names, as a terminal pastes a drag and drop: what SyTUI's `parsePastedPaths`
 * reads, or a whole paste that is one path copied with its spaces unescaped. Empty when the paste
 * is anything else.
 */
export function pastedPaths(pasted: string): readonly string[] {
  const trimmed = pasted.trim();
  let paths = parsePastedPaths(trimmed);
  if (paths.length === 0 && !/['\n]/u.test(trimmed)) paths = parsePastedPaths(`'${trimmed}'`);
  return paths.some(unsafe) ? [] : paths;
}

/** `pastedPaths` when every one of them has one of the `extensions`, otherwise `undefined`. */
export function droppedImagePaths(
  pasted: string,
  extensions: ReadonlySet<string>,
): readonly string[] | undefined {
  const paths = pastedPaths(pasted);
  return paths.length > 0 && paths.every((path) => isImagePath(path, extensions))
    ? paths
    : undefined;
}

/** A path as text to paste or insert: quoted when a space would split it. */
export const quotedPath = (path: string): string => (/\s/u.test(path) ? `'${path}'` : path);

/** The absolute path of `path` for a session working in `workspace`; `~` is the home folder. */
export function absolutePath(path: string, workspace: string): string {
  if (path === "~" || path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return isAbsolute(path) ? path : resolve(workspace, path);
}
