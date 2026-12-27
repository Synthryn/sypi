import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, lstatSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { compose, Readable, Transform } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { extract } from "tar";
import { PROVISION_LIMITS } from "./plan.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

const MAX_REDIRECTS = 5;

export interface Expected {
  readonly algorithm: "sha256" | "sha512";
  /** Hex for sha256, base64 for sha512 (SRI). */
  readonly digest: string;
  readonly encoding: "hex" | "base64";
  readonly size: number;
}

/**
 * Download to `file`, enforcing https at every hop, an exact pinned size and the pinned digest.
 * The file is only trustworthy when this resolves; callers delete the staging area on rejection.
 */
export async function fetchVerified(
  fetcher: typeof fetch,
  url: string,
  expected: Expected,
  file: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  let current = url;
  let response: Response | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    response = await fetcher(current, {
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
      headers: { accept: "application/octet-stream" },
    });
    if (response.status < 300 || response.status >= 400) break;
    const location = response.headers.get("location");
    await response.body?.cancel();
    const next = location === null ? undefined : new URL(location, current);
    if (next?.protocol !== "https:" || next.username !== "" || next.password !== "")
      throw new Error("Download redirected to a non-https location");
    current = next.href;
    response = undefined;
  }
  if (response === undefined) throw new Error("Download redirected too many times");
  if (!response.ok || response.body === null) {
    await response.body?.cancel();
    throw new Error(`Download failed with status ${response.status}`);
  }
  if (expected.size > PROVISION_LIMITS.downloadBytes) throw new Error("Download exceeds limit");
  const hash = createHash(expected.algorithm);
  let received = 0;
  const guard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > expected.size) callback(new Error("Download is larger than the pinned size"));
      else {
        hash.update(chunk);
        callback(null, chunk);
      }
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
    guard,
    createWriteStream(file, { mode: 0o600, flags: "wx" }),
    ...(signal === undefined ? [] : [{ signal }]),
  );
  if (received !== expected.size) throw new Error("Download is smaller than the pinned size");
  if (hash.digest(expected.encoding) !== expected.digest)
    throw new Error("Download digest does not match the pinned digest");
}

function safeEntryPath(path: string): string {
  if (
    path === "" ||
    path.includes("\\") ||
    path.includes("\0") ||
    posix.isAbsolute(path) ||
    path.split("/").some((part) => part === "..")
  )
    throw new Error("Unsafe archive path");
  return path;
}

/** Whether `target`, read from the directory `from`, stays inside the root without stepping through a link in `links`. */
function staysInside(from: string, target: string, links: ReadonlySet<string>): boolean {
  const walked: string[] = from === "." ? [] : from.split("/");
  const parts = target.split("/");
  for (const [index, part] of parts.entries()) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (walked.length === 0) return false;
      walked.pop();
      continue;
    }
    walked.push(part);
    // `a/..` after a link `a` leaves the directory the lexical path suggests.
    if (index < parts.length - 1 && links.has(walked.join("/"))) return false;
  }
  return true;
}

/**
 * Unpack a .tgz into `directory` (which exists). Links are allowed only when relative and
 * contained after stripping; hard links, devices and FIFOs are refused. Output is bounded.
 */
export async function extractTgz(
  file: string,
  directory: string,
  stripComponents: number,
): Promise<void> {
  let violation: Error | undefined;
  let total = 0;
  let entries = 0;
  const links = new Set<string>();
  const reject = (message: string) => {
    violation ??= new Error(message);
    return false;
  };
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.length;
      if (total > PROVISION_LIMITS.extractedBytes) callback(new Error("Archive expands too far"));
      else callback(null, chunk);
    },
  });
  await extract({
    input: compose(createReadStream(file), createGunzip(), counter),
    cwd: directory,
    strip: stripComponents,
    strict: true,
    preservePaths: false,
    preserveOwner: false,
    noMtime: true,
    maxMetaEntrySize: 64 * 1024,
    filter(path, entry) {
      if (violation) return false;
      const type = "type" in entry ? entry.type : "File";
      entries += 1;
      if (entries > PROVISION_LIMITS.entries) return reject("Archive has too many entries");
      try {
        safeEntryPath(path);
      } catch {
        return reject("Unsafe archive path");
      }
      if (type === "SymbolicLink") {
        const target = "linkpath" in entry ? entry.linkpath : "";
        const kept = path.split("/").slice(stripComponents);
        if (kept.length === 0) return false;
        if (
          target === "" ||
          posix.isAbsolute(target) ||
          target.includes("\\") ||
          !staysInside(posix.dirname(kept.join("/")), target, links)
        )
          return reject("Archive link escapes the runtime directory");
        links.add(kept.join("/"));
      } else if (type !== "File" && type !== "Directory" && type !== "OldFile")
        return reject("Archive contains special or hard-link entries");
      if ("mode" in entry)
        entry.mode = type === "Directory" ? 0o755 : 0o600 | ((entry.mode ?? 0) & 0o111);
      return true;
    },
  });
  if (violation) throw violation;
}

/** Reject links that leave `root` or non-regular entries anywhere under it. */
export function assertContained(root: string): void {
  const base = resolve(root);
  const realBase = realPath(base);
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        const target = resolve(dirname(path), readlinkSync(path));
        const rel = relative(base, target);
        if (rel.startsWith("..") || posix.isAbsolute(rel) || readlinkSync(path).startsWith("/"))
          throw new Error("Runtime contains a link outside its directory");
        // The lexical check is blind to `link/..`; a link that resolves must resolve inside.
        let real: string | undefined;
        try {
          real = realPath(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (real !== undefined && relative(realBase, real).startsWith(".."))
          throw new Error("Runtime contains a link outside its directory");
      } else if (stat.isDirectory()) walk(path);
      else if (!stat.isFile()) throw new Error("Runtime contains a special file");
    }
  };
  walk(base);
}
