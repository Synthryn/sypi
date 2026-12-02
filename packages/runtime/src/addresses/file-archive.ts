import { closeSync, createReadStream, fstatSync, openSync, readSync } from "node:fs";
import { createGunzip, createInflateRaw } from "node:zlib";
import type { Readable } from "node:stream";
import { AddressError } from "./types.ts";

export type ArchiveKind = "zip" | "tar" | "tar.gz";
export interface ArchiveEntry {
  readonly path: string;
  readonly size: number;
  readonly dir: boolean;
}

const MAX_ENTRIES = 100_000;
const MAX_DIRECTORY = 64 * 1024 * 1024;
/** Decompressed tar bytes inspected per call, so a hostile .tar.gz cannot pin the process. */
const MAX_SCAN = 512 * 1024 * 1024;
const BLOCK = 512;

export function archiveKind(name: string): ArchiveKind | undefined {
  if (/\.zip$/iu.test(name)) return "zip";
  if (/\.tar$/iu.test(name)) return "tar";
  return /\.(?:tgz|tar\.gz)$/iu.test(name) ? "tar.gz" : undefined;
}

function readAt(fd: number, length: number, position: number): Buffer {
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, out, done, length - done, position + done);
    if (n === 0) break;
    done += n;
  }
  return out.subarray(0, done);
}

async function collect(source: Readable, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of source as AsyncIterable<Buffer>) {
      parts.push(chunk);
      total += chunk.length;
      if (total >= limit) break;
    }
  } finally {
    source.destroy();
  }
  return Buffer.concat(parts).subarray(0, limit);
}

interface ZipEntry extends ArchiveEntry {
  readonly method: number;
  readonly compressed: number;
  readonly offset: number;
  readonly encrypted: boolean;
}

function zipEntries(file: string): ZipEntry[] {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const tail = readAt(fd, Math.min(size, 65557), Math.max(0, size - 65557));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0 || end + 22 > tail.length)
      throw new AddressError("damaged zip: no directory record");
    const count = tail.readUInt16LE(end + 10);
    const length = tail.readUInt32LE(end + 12);
    const offset = tail.readUInt32LE(end + 16);
    if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff)
      throw new AddressError("zip64 archives are not supported");
    if (length > MAX_DIRECTORY || offset + length > size)
      throw new AddressError("damaged zip: directory out of range");
    const directory = readAt(fd, length, offset);
    const entries: ZipEntry[] = [];
    let at = 0;
    while (at + 46 <= directory.length && directory.readUInt32LE(at) === 0x02014b50) {
      if (entries.length >= MAX_ENTRIES) break;
      const flags = directory.readUInt16LE(at + 8);
      const nameLength = directory.readUInt16LE(at + 28);
      const compressed = directory.readUInt32LE(at + 20);
      const usize = directory.readUInt32LE(at + 24);
      const local = directory.readUInt32LE(at + 42);
      if (compressed === 0xffffffff || usize === 0xffffffff || local === 0xffffffff)
        throw new AddressError("zip64 archives are not supported");
      const path = directory
        .subarray(at + 46, at + 46 + nameLength)
        .toString(flags & 0x800 ? "utf8" : "latin1");
      entries.push({
        path,
        size: usize,
        dir: path.endsWith("/"),
        method: directory.readUInt16LE(at + 10),
        compressed,
        offset: local,
        encrypted: (flags & 1) === 1,
      });
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

async function zipHead(file: string, entry: ZipEntry, limit: number): Promise<Buffer> {
  if (entry.encrypted) throw new AddressError(`${entry.path} is encrypted`);
  if (entry.method !== 0 && entry.method !== 8)
    throw new AddressError(`${entry.path} uses unsupported compression method ${entry.method}`);
  const fd = openSync(file, "r");
  let start: number;
  try {
    const local = readAt(fd, 30, entry.offset);
    if (local.length < 30 || local.readUInt32LE(0) !== 0x04034b50)
      throw new AddressError("damaged zip: bad local header");
    start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  } finally {
    closeSync(fd);
  }
  if (entry.compressed === 0) return Buffer.alloc(0);
  const raw = createReadStream(file, { start, end: start + entry.compressed - 1 });
  if (entry.method === 0) return collect(raw, limit);
  const inflate = createInflateRaw();
  raw.on("error", (error) => inflate.destroy(error));
  return collect(raw.pipe(inflate), limit);
}

/** Reads a tar's bytes in the sizes its headers ask for, counting what a hostile file makes us decompress. */
class Bytes {
  readonly #chunks: AsyncIterator<Buffer>;
  #held = Buffer.alloc(0);
  #pulled = 0;

  constructor(source: Readable) {
    this.#chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  async take(length: number): Promise<Buffer> {
    while (this.#held.length < length) {
      const next = await this.#chunks.next();
      if (next.done === true) break;
      this.#pulled += next.value.length;
      if (this.#pulled > MAX_SCAN) throw new AddressError("the archive is too large to scan");
      this.#held = Buffer.concat([this.#held, next.value]);
    }
    const out = this.#held.subarray(0, length);
    this.#held = this.#held.subarray(out.length);
    return out;
  }

  async skip(length: number): Promise<void> {
    for (let left = length; left > 0;)
      left -= (await this.take(Math.min(left, 1 << 20))).length || left;
  }
}

const text = (bytes: Buffer): string => {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end < 0 ? bytes.length : end).toString("utf8");
};

function octal(header: Buffer, from: number, length: number): number {
  if (((header[from] ?? 0) & 0x80) !== 0) {
    let value = (header[from] ?? 0) & 0x7f;
    for (let i = 1; i < length; i++) value = value * 256 + (header[from + i] ?? 0);
    return value;
  }
  const digits = text(header.subarray(from, from + length)).trim();
  return digits === "" ? 0 : Number.parseInt(digits, 8);
}

function validChecksum(header: Buffer): boolean {
  let sum = 0;
  for (let k = 0; k < BLOCK; k++) sum += k >= 148 && k < 156 ? 32 : (header[k] ?? 0);
  return sum === octal(header, 148, 8);
}

/** `path`, `size` and friends a pax record overrides for the next entry. */
function pax(body: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  for (const line of body.toString("utf8").split("\n")) {
    const found = /^\d+ ([^=]+)=(.*)$/u.exec(line);
    if (found !== null) records.set(found[1] ?? "", found[2] ?? "");
  }
  return records;
}

interface TarVisit {
  /** How many leading bytes of this entry's body to collect; 0 skips it. */
  want(entry: ArchiveEntry & { readonly type: string }): number;
  /** Returns true to stop scanning. */
  entry(entry: ArchiveEntry & { readonly type: string }, head: Buffer): boolean;
}

async function scanTar(file: string, kind: ArchiveKind, visit: TarVisit): Promise<void> {
  const raw = createReadStream(file);
  let source: Readable = raw;
  if (kind === "tar.gz") {
    const gunzip = createGunzip();
    raw.on("error", (error) => gunzip.destroy(error));
    source = raw.pipe(gunzip);
  }
  const bytes = new Bytes(source);
  let name: string | undefined;
  let size: number | undefined;
  try {
    for (;;) {
      const header = await bytes.take(BLOCK);
      if (header.length < BLOCK || header.every((byte) => byte === 0)) return;
      if (!validChecksum(header)) throw new AddressError("damaged tar: bad header checksum");
      const type = String.fromCharCode(header[156] || 48);
      const length = octal(header, 124, 12);
      const padding = (BLOCK - (length % BLOCK)) % BLOCK;
      if (type === "L" || type === "x" || type === "g") {
        const body = await bytes.take(length);
        await bytes.skip(padding);
        if (type === "L") name = text(body);
        if (type === "x") {
          const records = pax(body);
          name = records.get("path") ?? name;
          size = records.has("size") ? Number(records.get("size")) : size;
        }
        continue;
      }
      const prefix = text(header.subarray(345, 500));
      const path = name ?? `${prefix === "" ? "" : `${prefix}/`}${text(header.subarray(0, 100))}`;
      const bodySize = size ?? length;
      const bodyPadding = (BLOCK - (bodySize % BLOCK)) % BLOCK;
      name = size = undefined;
      const entry = { path, size: bodySize, dir: type === "5" || path.endsWith("/"), type };
      const want = Math.min(visit.want(entry), bodySize);
      const head = want > 0 ? await bytes.take(want) : Buffer.alloc(0);
      if (visit.entry(entry, head)) return;
      await bytes.skip(bodySize - head.length + bodyPadding);
    }
  } finally {
    source.destroy();
  }
}

export async function listArchive(file: string, kind: ArchiveKind): Promise<ArchiveEntry[]> {
  if (kind === "zip") return zipEntries(file);
  const entries: ArchiveEntry[] = [];
  await scanTar(file, kind, {
    want: () => 0,
    entry(entry) {
      if (entries.length >= MAX_ENTRIES) return true;
      entries.push({ path: entry.path, size: entry.size, dir: entry.dir });
      return false;
    },
  });
  return entries;
}

const same = (a: string, b: string): boolean =>
  a.replace(/^\.?\//u, "") === b.replace(/^\.?\//u, "");

/** The first `limit` bytes of the entry at `path`, or undefined when there is none; nothing is extracted to disk. */
export async function readArchiveEntry(
  file: string,
  kind: ArchiveKind,
  path: string,
  limit: number,
): Promise<{ readonly size: number; readonly head: Buffer; readonly more: boolean } | undefined> {
  if (kind === "zip") {
    const found = zipEntries(file).find((entry) => !entry.dir && same(entry.path, path));
    if (found === undefined) return undefined;
    const head = await zipHead(file, found, limit + 1);
    return { size: found.size, head: head.subarray(0, limit), more: head.length > limit };
  }
  let result: { size: number; head: Buffer; more: boolean } | undefined;
  await scanTar(file, kind, {
    want: (entry) => (!entry.dir && same(entry.path, path) ? limit + 1 : 0),
    entry(entry, head) {
      if (entry.dir || !same(entry.path, path)) return false;
      if (entry.type === "1" || entry.type === "2")
        throw new AddressError(`${entry.path} is a link, not a file`);
      result = { size: entry.size, head: head.subarray(0, limit), more: head.length > limit };
      return true;
    },
  });
  return result;
}
