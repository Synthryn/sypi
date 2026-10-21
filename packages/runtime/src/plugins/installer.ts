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
  readdirSync,
  renameSync,
  rmSync,
  constants,
} from "node:fs";
import { join, posix } from "node:path";
import { gunzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { t, x } from "tar";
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
function tree(directory: string, seal = false): string[] {
  const result: string[] = [];
  for (const name of readdirSync(directory).toSorted()) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      result.push(`${name}/`, ...tree(path, seal).map((entry) => `${name}/${entry}`));
      if (seal) chmodSync(path, 0o500);
    } else if (stat.isFile() && stat.nlink === 1) {
      result.push(`${name}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
      if (seal) chmodSync(path, 0o400);
    } else throw new Error("unsupported staged entry");
  }
  return result;
}
const unseal = (path: string) => {
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) {
    const child = join(path, name);
    if (lstatSync(child).isDirectory()) unseal(child);
  }
};
/** No scripts, downloads, links, or evaluation. The reviewed digest identifies archive bytes. */
export function stageLocalArtifact(input: {
  artifactPath: string;
  review: ReviewedArtifact;
  stagingDirectory: string;
}): string {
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
    archive = readFileSync(fd);
    if (archive.length > ARCHIVE_LIMITS.archiveBytes) throw new Error("archive size limit");
  } finally {
    closeSync(fd);
  }
  if (`sha256:${createHash("sha256").update(archive).digest("hex")}` !== input.review.sha256)
    throw new Error("artifact digest mismatch");
  const bytes = gunzipSync(archive, {
    maxOutputLength: ARCHIVE_LIMITS.totalBytes + ARCHIVE_LIMITS.entries * 1024 + 1024,
  });
  const paths = new Set<string>();
  let total = 0;
  t({
    sync: true,
    strict: true,
    maxMetaEntrySize: 64 * 1024,
    onReadEntry(entry) {
      const path = safePath(entry.path);
      if (paths.has(path)) throw new Error("duplicate archive path");
      paths.add(path);
      if (paths.size > ARCHIVE_LIMITS.entries) throw new Error("archive entry count limit");
      if (entry.type !== "File" && entry.type !== "Directory")
        throw new Error("archive links and special entries are forbidden");
      if (
        !Number.isSafeInteger(entry.size) ||
        entry.size < 0 ||
        entry.size > ARCHIVE_LIMITS.entryBytes
      )
        throw new Error("archive entry size limit");
      total += entry.size;
      if (total > ARCHIVE_LIMITS.totalBytes) throw new Error("archive total size limit");
    },
  }).end(bytes);
  mkdirSync(input.stagingDirectory, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(input.stagingDirectory, ".stage-"));
  try {
    x({
      cwd: temporary,
      sync: true,
      strict: true,
      noChmod: true,
      noMtime: true,
      maxMetaEntrySize: 64 * 1024,
    }).end(bytes);
    const manifest: unknown = JSON.parse(
      readFileSync(join(temporary, "plugin-manifest.json"), "utf8"),
    );
    if (!isDeepStrictEqual(manifest, input.review.manifest))
      throw new Error("extracted manifest differs from review");
    const destination = join(input.stagingDirectory, stagedPackageKey(input.review));
    const contents = tree(temporary);
    if (existsSync(destination)) {
      if (!isDeepStrictEqual(tree(destination), contents))
        throw new Error("immutable staged package differs");
      return destination;
    }
    tree(temporary, true);
    renameSync(temporary, destination);
    chmodSync(destination, 0o500);
    return destination;
  } finally {
    if (existsSync(temporary)) {
      unseal(temporary);
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}
