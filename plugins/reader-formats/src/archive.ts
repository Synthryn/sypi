import { closeSync, createReadStream, openSync, readSync } from "node:fs";
import { createGunzip, createInflateRaw } from "node:zlib";
import { pipeline, type Readable } from "node:stream";
import { scanTar, validChecksum, type TarEntry, type TarOptions } from "./tar.ts";
import { Unsupported } from "./paths.ts";

type ArchiveKind = "zip" | "tar" | "tar.gz";
interface ArchiveEntry {
  readonly path: string;
  readonly size: number;
  readonly dir: boolean;
}

/** The archive has no such entry, or the entry is a folder: an address may list it instead. */
export class NoEntry extends Error {}

const u64 = (buffer: Buffer, at: number): number => {
  const value = buffer.readBigUInt64LE(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Unsupported("Damaged zip: size out of range");
  return Number(value);
};

export const MAX_ENTRIES = 100000;
const MAX_CENTRAL_DIRECTORY = 64 * 1024 * 1024;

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

export function detect(file: string): ArchiveKind {
  const fd = openSync(file, "r");
  try {
    const head = readAt(fd, 512, 0);
    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && [3, 5].includes(head[2] ?? 0))
      return "zip";
    if (head[0] === 0x1f && head[1] === 0x8b) return "tar.gz";
    if (head.length === 512 && validChecksum(head)) return "tar";
  } finally {
    closeSync(fd);
  }
  throw new Unsupported("Unsupported archive; expected zip, tar or tar.gz");
}

interface ZipEntry extends ArchiveEntry {
  readonly method: number;
  readonly compressed: number;
  readonly offset: number;
  readonly encrypted: boolean;
}

function zipEntries(file: string, size: number): ZipEntry[] {
  const fd = openSync(file, "r");
  try {
    const tailLength = Math.min(size, 65557);
    const tail = readAt(fd, tailLength, size - tailLength);
    const at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (at < 0 || at + 22 > tail.length)
      throw new Unsupported("Damaged zip: no end-of-central-directory record");
    let length = tail.readUInt32LE(at + 12);
    let offset = tail.readUInt32LE(at + 16);
    if (tail.readUInt16LE(at + 10) === 0xffff || length === 0xffffffff || offset === 0xffffffff) {
      // zip64: a locator right before the end record points at the wide end record.
      const locator = size - tailLength + at - 20;
      const found = locator < 0 ? Buffer.alloc(0) : readAt(fd, 20, locator);
      if (found.length < 20 || found.readUInt32LE(0) !== 0x07064b50)
        throw new Unsupported("Damaged zip64: no end-of-central-directory locator");
      const wide = readAt(fd, 56, u64(found, 8));
      if (wide.length < 56 || wide.readUInt32LE(0) !== 0x06064b50)
        throw new Unsupported("Damaged zip64: bad end-of-central-directory record");
      length = u64(wide, 40);
      offset = u64(wide, 48);
    }
    if (length > MAX_CENTRAL_DIRECTORY || offset + length > size)
      throw new Unsupported("Damaged zip: central directory out of range");
    const directory = readAt(fd, length, offset);
    const entries: ZipEntry[] = [];
    let p = 0;
    while (p + 46 <= directory.length && directory.readUInt32LE(p) === 0x02014b50) {
      if (entries.length >= MAX_ENTRIES) break;
      const flags = directory.readUInt16LE(p + 8);
      const nameLength = directory.readUInt16LE(p + 28);
      const extra = directory.readUInt16LE(p + 30);
      const comment = directory.readUInt16LE(p + 32);
      const name = directory
        .subarray(p + 46, p + 46 + nameLength)
        .toString(flags & 0x800 ? "utf8" : "latin1");
      let compressed = directory.readUInt32LE(p + 20);
      let usize = directory.readUInt32LE(p + 24);
      let local = directory.readUInt32LE(p + 42);
      if (compressed === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) {
        // The real values are in the zip64 extra field, in this order, for each field set to all ones.
        const extras = directory.subarray(p + 46 + nameLength, p + 46 + nameLength + extra);
        let q = 0;
        let wide: Buffer | undefined;
        while (q + 4 <= extras.length) {
          const id = extras.readUInt16LE(q);
          const part = extras.readUInt16LE(q + 2);
          if (id === 1) wide = extras.subarray(q + 4, q + 4 + part);
          q += 4 + part;
        }
        let w = 0;
        const next = (): number => {
          if (!wide || w + 8 > wide.length)
            throw new Unsupported("Damaged zip64: missing size field");
          w += 8;
          return u64(wide, w - 8);
        };
        if (usize === 0xffffffff) usize = next();
        if (compressed === 0xffffffff) compressed = next();
        if (local === 0xffffffff) local = next();
      }
      entries.push({
        path: name,
        size: usize,
        dir: name.endsWith("/"),
        method: directory.readUInt16LE(p + 10),
        compressed,
        offset: local,
        encrypted: (flags & 1) === 1,
      });
      p += 46 + nameLength + extra + comment;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

export interface Listing {
  readonly kind: ArchiveKind;
  readonly entries: readonly ArchiveEntry[];
  /** True when listing stopped at the entry cap. */
  readonly capped: boolean;
}

function tarSource(file: string, kind: ArchiveKind): Readable {
  const raw = createReadStream(file);
  if (kind === "tar") return raw;
  // pipeline: destroying the decompressor also closes the file.
  return pipeline(raw, createGunzip(), () => undefined);
}

export async function listArchive(
  file: string,
  size: number,
  options: TarOptions = {},
): Promise<Listing> {
  const kind = detect(file);
  if (kind === "zip") {
    const entries = zipEntries(file, size);
    return { kind, entries, capped: entries.length >= MAX_ENTRIES };
  }
  const entries: ArchiveEntry[] = [];
  let capped = false;
  await scanTar(
    tarSource(file, kind),
    {
      want: () => 0,
      entry(entry) {
        if (entries.length >= MAX_ENTRIES) {
          capped = true;
          return true;
        }
        entries.push({ path: entry.path, size: entry.size, dir: entry.dir });
        return false;
      },
    },
    options,
  );
  return { kind, entries, capped };
}

export interface Member {
  readonly kind: ArchiveKind;
  readonly path: string;
  readonly size: number;
  readonly head: Buffer;
  /** True when the entry has more bytes than were collected. */
  readonly more: boolean;
}

async function collect(source: Readable, limit: number, skip: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let total = 0;
  let left = skip;
  try {
    for await (const chunk of source as AsyncIterable<Buffer>) {
      const piece = left >= chunk.length ? chunk.subarray(chunk.length) : chunk.subarray(left);
      left = Math.max(0, left - chunk.length);
      parts.push(piece);
      total += piece.length;
      if (total >= limit) break;
    }
  } finally {
    source.destroy();
  }
  return Buffer.concat(parts).subarray(0, limit);
}

/** Reads the first `limit` bytes of `entry`; archive entries are never extracted to disk. */
export async function readMember(
  file: string,
  size: number,
  entry: string,
  limit: number,
  options: TarOptions = {},
  offset = 0,
): Promise<Member> {
  const kind = detect(file);
  const normalized = entry.replace(/^\.?\//u, "");
  const same = (path: string) => path === entry || path.replace(/^\.?\//u, "") === normalized;
  if (kind === "zip") {
    const found = zipEntries(file, size).find((candidate) => same(candidate.path));
    if (!found) throw new NoEntry(`No entry ${entry} in the archive`);
    if (found.dir) throw new NoEntry(`${entry} is a directory`);
    if (found.encrypted) throw new Error(`${entry} is encrypted`);
    if (found.method !== 0 && found.method !== 8)
      throw new Error(`${entry} uses unsupported compression method ${found.method}`);
    const fd = openSync(file, "r");
    let start: number;
    try {
      const local = readAt(fd, 30, found.offset);
      if (local.length < 30 || local.readUInt32LE(0) !== 0x04034b50)
        throw new Unsupported("Damaged zip: bad local header");
      start = found.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    } finally {
      closeSync(fd);
    }
    const raw = createReadStream(file, { start, end: start + Math.max(found.compressed, 1) - 1 });
    // pipeline: destroying the inflater on an early stop also closes the file.
    const stream: Readable =
      found.method === 8 ? pipeline(raw, createInflateRaw(), () => undefined) : raw;
    const head =
      found.compressed === 0 && found.size === 0
        ? Buffer.alloc(0)
        : await collect(stream, limit + 1, offset);
    return {
      kind,
      path: found.path,
      size: found.size,
      head: head.subarray(0, limit),
      more: head.length > limit,
    };
  }
  let result: Member | undefined;
  await scanTar(
    tarSource(file, kind),
    {
      want: (candidate: TarEntry) => (same(candidate.path) ? limit + 1 : 0),
      skip: () => offset,
      entry(candidate, head) {
        if (!same(candidate.path)) return false;
        if (candidate.dir) throw new NoEntry(`${entry} is a directory`);
        if (candidate.type === "2" || candidate.type === "1")
          throw new Error(`${entry} is a link to ${candidate.link}`);
        result = {
          kind,
          path: candidate.path,
          size: candidate.size,
          head: head.subarray(0, limit),
          more: head.length > limit,
        };
        return true;
      },
    },
    options,
  );
  if (!result) throw new NoEntry(`No entry ${entry} in the archive`);
  return result;
}
