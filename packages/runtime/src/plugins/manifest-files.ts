import { relative, sep, isAbsolute, join, resolve } from "node:path";
import { reject, object, MAX_MANIFEST_BYTES, MAX_TOTAL_METADATA_BYTES } from "./manifest-values.ts";
import { lstat, type FileHandle, open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import type { ReadPluginManifestImpactInput } from "./manifest.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { parseCachedManifest } from "./manifest-cache.ts";

function within(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return (
    pathFromRoot === "" ||
    (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot))
  );
}

function safeRelativePath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 1_024 ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[A-Za-z]:/u.test(value) ||
    value.includes("\0")
  ) {
    return false;
  }
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

interface ManifestPathComponent {
  readonly path: string;
  readonly device: bigint;
  readonly inode: bigint;
  readonly kind: "directory" | "file";
}

interface ManifestRootIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

async function manifestPathComponents(
  root: string,
  target: string,
  rootIdentity: ManifestRootIdentity,
): Promise<readonly ManifestPathComponent[]> {
  if (!within(root, target) || target === root) reject("unsafe-path");
  const parts = relative(root, target).split(sep);
  const rootInfo = await lstat(root, { bigint: true });
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    rootInfo.dev !== rootIdentity.device ||
    rootInfo.ino !== rootIdentity.inode
  ) {
    reject("unsafe-path");
  }
  const components: ManifestPathComponent[] = [
    { path: root, device: rootInfo.dev, inode: rootInfo.ino, kind: "directory" },
  ];
  let current = root;

  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current, { bigint: true });
    const final = index === parts.length - 1;
    if (info.isSymbolicLink() || (final ? !info.isFile() : !info.isDirectory())) {
      reject("unsafe-path");
    }
    components.push({
      path: current,
      device: info.dev,
      inode: info.ino,
      kind: final ? "file" : "directory",
    });
  }
  return components;
}

function samePathComponents(
  left: readonly ManifestPathComponent[],
  right: readonly ManifestPathComponent[],
): boolean {
  return (
    left.length === right.length &&
    left.every((component, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        component.path === other.path &&
        component.device === other.device &&
        component.inode === other.inode &&
        component.kind === other.kind
      );
    })
  );
}

function metadataOpenFlags(): number {
  const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants;
  // Windows has neither flag; the identity taken from lstat and compared on the handle stands in.
  if (process.platform === "win32") return O_RDONLY;
  if (
    O_NOFOLLOW === undefined ||
    O_NOFOLLOW === 0 ||
    O_NONBLOCK === undefined ||
    O_NONBLOCK === 0
  ) {
    reject("safe-open-unavailable");
  }
  return O_RDONLY | O_NOFOLLOW | O_NONBLOCK;
}

async function readBoundedManifest(
  root: string,
  path: string,
  rootIdentity: ManifestRootIdentity,
): Promise<Uint8Array> {
  const components = await manifestPathComponents(root, path, rootIdentity);
  const expectedFile = components.at(-1);
  if (expectedFile === undefined || expectedFile.kind !== "file") reject("unsafe-path");

  let file: FileHandle;
  try {
    file = await open(path, metadataOpenFlags());
  } catch (error) {
    const code = object(error)?.["code"];
    if (code === "ELOOP") reject("unsafe-path");
    if (code === "EINVAL" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "ENOSYS") {
      reject("safe-open-unavailable");
    }
    throw error;
  }
  try {
    const before = await file.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.dev !== expectedFile.device ||
      before.ino !== expectedFile.inode
    ) {
      reject("unsafe-path");
    }
    const checkedAgain = await manifestPathComponents(root, path, rootIdentity);
    if (!samePathComponents(components, checkedAgain)) reject("unsafe-path");
    if (before.size > BigInt(MAX_MANIFEST_BYTES)) reject("limit-exceeded");

    // One spare byte detects growth; sizing from the stat avoids a megabyte buffer per manifest.
    const buffer = new Uint8Array(Number(before.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs
    ) {
      reject("invalid-metadata");
    }
    if (length > MAX_MANIFEST_BYTES || BigInt(length) !== before.size) reject("limit-exceeded");
    return buffer.slice(0, length);
  } finally {
    await file.close();
  }
}

const READ_BATCH = 64;

export async function readManifests(
  input: ReadPluginManifestImpactInput,
): Promise<readonly PluginManifest[]> {
  if (
    typeof input.rootDirectory !== "string" ||
    input.rootDirectory.length === 0 ||
    !Array.isArray(input.manifestPaths)
  ) {
    reject("invalid-metadata");
  }

  const root = await realpath(input.rootDirectory);
  const rootInfo = await lstat(root, { bigint: true });
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) reject("invalid-metadata");
  const rootIdentity = { device: rootInfo.dev, inode: rootInfo.ino };

  const paths: string[] = [];
  const uniquePaths = new Set<string>();
  for (const manifestPath of input.manifestPaths) {
    if (!safeRelativePath(manifestPath)) reject("unsafe-path");
    const target = resolve(root, ...manifestPath.split("/"));
    if (!within(root, target)) reject("unsafe-path");
    if (uniquePaths.has(target)) reject("duplicate-manifest-file");
    uniquePaths.add(target);
    paths.push(target);
  }

  let totalBytes = 0;
  const manifests: PluginManifest[] = [];
  // Reads overlap a batch at a time, so any number of plugins never opens more than
  // READ_BATCH files at once; results are consumed in order so the first failing manifest
  // still decides the rejection reason.
  for (let start = 0; start < paths.length; start += READ_BATCH) {
    const reads = paths
      .slice(start, start + READ_BATCH)
      .map((path) => readBoundedManifest(root, path, rootIdentity));
    for (const read of reads) read.catch(() => undefined);
    for (const read of reads) {
      const bytes = await read;
      totalBytes += bytes.length;
      if (totalBytes > MAX_TOTAL_METADATA_BYTES) reject("limit-exceeded");
      manifests.push(parseCachedManifest(bytes));
    }
  }
  return manifests;
}
