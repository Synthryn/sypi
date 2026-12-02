import type { Readable } from "node:stream";
import { Unsupported } from "./paths.ts";

export interface TarEntry {
  readonly path: string;
  readonly size: number;
  readonly dir: boolean;
  readonly type: string;
  readonly link: string;
}

interface TarScan {
  /** How many leading bytes of the entry's body to collect; 0 skips it. */
  want(entry: TarEntry): number;
  /** Return true to stop scanning (the source is destroyed). */
  entry(entry: TarEntry, head: Buffer): boolean;
}

const BLOCK = 512;
/** Decompressed bytes inspected per call, so a hostile .tar.gz cannot pin the process. */
const MAX_SCAN_BYTES = 1024 * 1024 * 1024;

function field(header: Buffer, from: number, length: number): string {
  const slice = header.subarray(from, from + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? slice.length : end).toString("utf8");
}

function cstring(body: Buffer): string {
  const end = body.indexOf(0);
  return body.subarray(0, end < 0 ? body.length : end).toString("utf8");
}

function number(header: Buffer, from: number, length: number): number {
  const first = header[from] ?? 0;
  if (first & 0x80) {
    let value = first & 0x7f;
    for (let k = 1; k < length; k++) value = value * 256 + (header[from + k] ?? 0);
    return value;
  }
  const text = field(header, from, length).trim();
  return text === "" ? 0 : Number.parseInt(text, 8);
}

export function validChecksum(header: Buffer): boolean {
  let sum = 0;
  for (let k = 0; k < BLOCK; k++) sum += k >= 148 && k < 156 ? 32 : (header[k] ?? 0);
  return Number.isFinite(number(header, 148, 8)) && sum === number(header, 148, 8);
}

function pax(body: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  const text = body;
  while (at < text.length) {
    const space = text.indexOf(32, at);
    const length = Number(text.subarray(at, space).toString("latin1"));
    if (space < 0 || !Number.isInteger(length) || length < 1) break;
    const record = text.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out.set(record.slice(0, eq), record.slice(eq + 1));
    at += length;
  }
  return out;
}

/** Streams a tar (already decompressed) through `scan` without holding more than one body prefix in memory. */
export async function scanTar(source: Readable, scan: TarScan): Promise<void> {
  let buffer: Buffer = Buffer.alloc(0);
  let scanned = 0;
  let header: TarEntry | undefined;
  let collect: Buffer[] = [];
  let collected = 0;
  let wanted = 0;
  let remaining = 0;
  let padding = 0;
  let metaKind: "x" | "L" | "K" | "g" | undefined;
  let longPath: string | undefined;
  let longLink: string | undefined;
  let paxPath: Map<string, string> | undefined;
  let zeros = 0;
  let first = true;
  let stopped = false;
  const finish = (): boolean => {
    if (!header) return false;
    const body = Buffer.concat(collect);
    if (metaKind) {
      if (metaKind === "L") longPath = cstring(body);
      else if (metaKind === "K") longLink = cstring(body);
      else if (metaKind === "x") paxPath = pax(body);
      header = undefined;
      return false;
    }
    const stop = scan.entry(header, body);
    header = undefined;
    return stop;
  };
  for await (const chunk of source as AsyncIterable<Buffer>) {
    scanned += chunk.length;
    if (scanned > MAX_SCAN_BYTES) throw new Error("Archive is larger than the 1 GiB scan limit");
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    for (;;) {
      if (header) {
        if (remaining > 0) {
          const take = Math.min(remaining, buffer.length);
          if (take === 0) break;
          if (collected < wanted) {
            const part = buffer.subarray(0, Math.min(take, wanted - collected));
            collect.push(Buffer.from(part));
            collected += part.length;
          }
          buffer = buffer.subarray(take);
          remaining -= take;
          if (remaining > 0) break;
        }
        const pad = Math.min(padding, buffer.length);
        buffer = buffer.subarray(pad);
        padding -= pad;
        if (padding > 0) break;
        if (finish()) {
          stopped = true;
          break;
        }
        collect = [];
        collected = 0;
        continue;
      }
      if (buffer.length < BLOCK) break;
      const block = Buffer.from(buffer.subarray(0, BLOCK));
      buffer = buffer.subarray(BLOCK);
      if (block.every((byte) => byte === 0)) {
        if (++zeros >= 2) {
          stopped = true;
          break;
        }
        first = false;
        continue;
      }
      if (!validChecksum(block)) throw new Unsupported("Not a tar archive (bad header checksum)");
      first = false;
      const type = String.fromCharCode(block[156] ?? 48);
      let size = number(block, 124, 12);
      let path = field(block, 0, 100);
      const prefix =
        block.subarray(257, 262).toString("latin1") === "ustar" ? field(block, 345, 155) : "";
      if (prefix) path = `${prefix}/${path}`;
      let link = field(block, 157, 100);
      if (!["x", "L", "K", "g"].includes(type)) {
        size = Number(paxPath?.get("size") ?? size);
        path = paxPath?.get("path") ?? longPath ?? path;
        link = paxPath?.get("linkpath") ?? longLink ?? link;
        longPath = longLink = undefined;
        paxPath = undefined;
      }
      metaKind = ["x", "L", "K", "g"].includes(type) ? (type as "x" | "L" | "K" | "g") : undefined;
      const entry: TarEntry = {
        path,
        size,
        dir: type === "5" || path.endsWith("/"),
        type,
        link,
      };
      header = entry;
      remaining = type === "5" ? 0 : size;
      padding = (BLOCK - (remaining % BLOCK)) % BLOCK;
      collect = [];
      collected = 0;
      wanted = metaKind ? Math.min(size, 65536) : scan.want(entry);
    }
    if (stopped) break;
  }
  if (first && !stopped) throw new Unsupported("Not a tar archive (empty)");
  if (header && !stopped && remaining > 0) throw new Unsupported("Truncated tar archive");
  if (!stopped && header) finish();
  source.destroy();
}
