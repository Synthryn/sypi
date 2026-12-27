import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  constants,
} from "node:fs";
import { join, posix } from "node:path";
import { gunzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { extractSync, listSync } from "tar";
import { windowsPathRefusal } from "../tools/windows-paths.ts";
import { stagedPackageKey, type ReviewedArtifact } from "./install-receipts.ts";

export const ARCHIVE_LIMITS = Object.freeze({
  archiveBytes: 32 * 1024 * 1024,
  entryBytes: 8 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  entries: 2048,
});
function safePath(path: string): string {
  const normalized = path.endsWith("/") ? path.slice(0, -1) : path;
  if (
    !normalized ||
    normalized.includes("\\") ||
    normalized.includes(":") ||
    normalized.includes("\0") ||
    posix.isAbsolute(normalized) ||
    normalized !== posix.normalize(normalized) ||
    normalized.split("/").some((part) => part === ".." || part === ".")
  )
    throw new Error("unsafe archive path");
  return normalized;
}
/**
 * Lists a staged package with a digest per file, sealing it read-only or checking the seal. Windows has
 * no mode bits: folders cannot be sealed there and a file shows only read-only, so what is verified is
 * that flag, the entry kinds and the content digests.
 */
function tree(directory: string, windows: boolean, seal = false): string[] {
  if (seal) chmodSync(directory, 0o500);
  else if (!windows && (lstatSync(directory).mode & 0o7777) !== 0o500)
    throw new Error("immutable staged package differs");
  const result: string[] = [];
  for (const name of readdirSync(directory).toSorted()) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      result.push(`${name}/`, ...tree(path, windows, seal).map((entry) => `${name}/${entry}`));
    } else if (stat.isFile() && stat.nlink === 1) {
      const mode = 0o400 | (stat.mode & 0o100);
      if (seal) chmodSync(path, mode);
      else if (windows ? (stat.mode & 0o222) !== 0 : (stat.mode & 0o7777) !== mode)
        throw new Error("immutable staged package differs");
      result.push(
        `${name}:${mode}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`,
      );
    } else throw new Error("unsupported staged entry");
  }
  return result;
}
const unseal = (path: string, windows: boolean) => {
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) {
    const child = join(path, name);
    if (lstatSync(child).isDirectory()) unseal(child, windows);
    // Windows refuses to delete a read-only file.
    else if (windows) chmodSync(child, 0o600);
  }
};
// No scripts, downloads, links or evaluation. The reviewed digest identifies the archive bytes.
export function stageLocalArtifact(input: {
  artifactPath: string;
  review: ReviewedArtifact;
  stagingDirectory: string;
  platform?: NodeJS.Platform;
}): string {
  const windows = (input.platform ?? process.platform) === "win32";
  if (!input.artifactPath.endsWith(".tgz")) throw new Error("a local .tgz is required");
  const fd = openSync(
    input.artifactPath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let archive: Buffer;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > ARCHIVE_LIMITS.archiveBytes)
      throw new Error("archive size limit");
    const chunks: Buffer[] = [];
    let captured = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(
        Math.min(64 * 1024, ARCHIVE_LIMITS.archiveBytes + 1 - captured),
      );
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      captured += count;
      if (captured > ARCHIVE_LIMITS.archiveBytes) throw new Error("archive size limit");
      chunks.push(chunk.subarray(0, count));
    }
    archive = Buffer.concat(chunks, captured);
  } finally {
    closeSync(fd);
  }
  if (`sha256:${createHash("sha256").update(archive).digest("hex")}` !== input.review.sha256)
    throw new Error("artifact digest mismatch");
  const bytes = gunzipSync(archive, {
    maxOutputLength: ARCHIVE_LIMITS.totalBytes + ARCHIVE_LIMITS.entries * 1024 + 1024,
  });
  const paths = new Set<string>();
  const components = new Map<string, { path: string; directory: boolean }>();
  let total = 0;
  listSync({
    input: bytes,
    strict: true,
    maxMetaEntrySize: 64 * 1024,
    onEntry(entry) {
      const path = safePath(entry.path);
      // Windows would write another file than the one named (`a.` is `a`, `a:b` is a stream of `a`).
      if (windows && windowsPathRefusal(path) !== undefined) throw new Error("unsafe archive path");
      if (paths.has(path)) throw new Error("duplicate archive path");
      paths.add(path);
      if (paths.size > ARCHIVE_LIMITS.entries) throw new Error("archive entry count limit");
      if (entry.type !== "File" && entry.type !== "Directory")
        throw new Error("archive links and special entries are forbidden");
      const parts = path.split("/");
      for (let index = 0; index < parts.length; index += 1) {
        const component = parts.slice(0, index + 1).join("/");
        // Decompose before casing; lowercase first so ẞ and ß both expand to ss.
        // Deliberately conservative: this also merges dotless I with ASCII I.
        const key = component
          .normalize("NFD")
          .toLowerCase()
          .toUpperCase()
          .toLowerCase()
          .normalize("NFD");
        const directory = index < parts.length - 1 || entry.type === "Directory";
        const previous = components.get(key);
        if (previous && (previous.path !== component || previous.directory !== directory))
          throw new Error("filesystem-equivalent archive paths");
        components.set(key, { path: component, directory });
      }
      if (
        !Number.isSafeInteger(entry.size) ||
        entry.size < 0 ||
        entry.size > ARCHIVE_LIMITS.entryBytes
      )
        throw new Error("archive entry size limit");
      total += entry.size;
      if (total > ARCHIVE_LIMITS.totalBytes) throw new Error("archive total size limit");
    },
  });
  mkdirSync(input.stagingDirectory, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(input.stagingDirectory, ".stage-"));
  // macOS cannot rename a non-writable directory; publish its writable envelope instead.
  const packageDirectory = join(temporary, "package");
  try {
    mkdirSync(packageDirectory, { mode: 0o700 });
    extractSync({
      input: bytes,
      cwd: packageDirectory,
      strict: true,
      chmod: false,
      noMtime: true,
      preserveOwner: false,
      filter(_path, entry) {
        entry.mode =
          "type" in entry && entry.type === "Directory"
            ? 0o700
            : 0o600 | ((entry.mode ?? 0) & 0o100);
        return true;
      },
      maxMetaEntrySize: 64 * 1024,
    });
    const manifest: unknown = JSON.parse(
      readFileSync(join(packageDirectory, "plugin-manifest.json"), "utf8"),
    );
    if (!isDeepStrictEqual(manifest, input.review.manifest))
      throw new Error("extracted manifest differs from review");
    const destination = join(input.stagingDirectory, stagedPackageKey(input.review));
    const publishedPackage = join(destination, "package");
    const contents = tree(packageDirectory, windows, true);
    if (existsSync(destination)) {
      if (!isDeepStrictEqual(tree(publishedPackage, windows), contents))
        throw new Error("immutable staged package differs");
      return publishedPackage;
    }
    renameSync(temporary, destination);
    return publishedPackage;
  } finally {
    if (existsSync(temporary)) {
      unseal(temporary, windows);
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}
