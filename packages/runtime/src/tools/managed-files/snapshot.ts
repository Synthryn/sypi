import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { MAX_FILE_READ_BYTES, readFileRange } from "../file-read.ts";
import {
  type FileSnapshot,
  type ManagedFileAdmissionSnapshot,
  type ManagedFileOwnerPort,
  type ManagedFileUserPolicy,
} from "./types.ts";
import { ownerHasCurrentAuthority, ownerIsRevoked, permissionGrants } from "./authority.ts";
import {
  checkPathComponents,
  digest,
  filePath,
  inside,
  relativeParts,
  resourceIdentity,
} from "./identity.ts";
import { safeReadFlags } from "../windows-paths.ts";

export async function readSnapshot(
  root: string,
  path: string,
  requireNonBlockingOpen = false,
): Promise<FileSnapshot> {
  await checkPathComponents(root, path);
  // Windows has no O_NOFOLLOW, so every read there is pinned to what `lstat` saw.
  const pinned = requireNonBlockingOpen || process.platform === "win32";
  const initialPath = pinned ? await lstat(path, { bigint: true }) : undefined;
  if (initialPath && (!initialPath.isFile() || initialPath.isSymbolicLink())) {
    throw new TypeError("managed file tools support regular files only");
  }
  const flags = requireNonBlockingOpen
    ? safeReadFlags()
    : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const handle = await open(path, flags);
  try {
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      (initialPath !== undefined &&
        (before.dev !== initialPath.dev || before.ino !== initialPath.ino))
    ) {
      throw new TypeError("managed file tools support regular files only");
    }
    if (before.size > BigInt(MAX_FILE_READ_BYTES)) {
      throw new RangeError(`managed file must not exceed ${MAX_FILE_READ_BYTES} bytes`);
    }
    if (before.size > BigInt(Number.MAX_SAFE_INTEGER))
      throw new RangeError("managed file is too large");
    const result = await readFileRange(handle, { offset: 0, length: Number(before.size) });
    const after = await handle.stat({ bigint: true });
    if (
      result.encoding !== "utf-8" ||
      result.bytesRead !== Number(before.size) ||
      before.size !== after.size ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw new Error("managed file changed during read or is not valid UTF-8");
    }
    if (pinned) {
      const afterPath = await lstat(path, { bigint: true });
      if (
        !afterPath.isFile() ||
        afterPath.dev !== before.dev ||
        afterPath.ino !== before.ino ||
        afterPath.size !== before.size ||
        afterPath.mtimeNs !== before.mtimeNs ||
        afterPath.ctimeNs !== before.ctimeNs
      ) {
        throw new Error("managed file changed during read");
      }
    }
    return {
      bytes: result.bytes,
      revision: digest(result.bytes),
      mode: Number(before.mode & 0o777n),
      identity: resourceIdentity(before),
    };
  } finally {
    await handle.close();
  }
}

/** Captures one permitted input without journaling it as a tool/effect receipt. */
export async function captureManagedFileSnapshotForAdmission(input: {
  readonly root: string;
  readonly path: string;
  readonly grantId: string;
  readonly grantDirectory: string;
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
}): Promise<ManagedFileAdmissionSnapshot> {
  const root = await realpath(input.root);
  const rootBefore = await lstat(root, { bigint: true });
  if (!rootBefore.isDirectory() || rootBefore.isSymbolicLink()) {
    throw new TypeError("managed file root must be a real directory");
  }
  const grants = permissionGrants(root, input.policy);
  const grantDirectoryParts = relativeParts(input.grantDirectory, "permission directory", true);
  const grantDirectory = resolve(root, ...grantDirectoryParts);
  const resource = filePath(root, input.path);
  const grant = grants.find(
    (candidate) =>
      candidate.id === input.grantId &&
      candidate.directory === grantDirectory &&
      candidate.operations.has("read") &&
      inside(candidate.directory, resource.path),
  );
  if (!grant) throw new TypeError("selected Skill file is not covered by a read grant");
  if (
    (await ownerIsRevoked(input.owner, grant.id)) ||
    !ownerHasCurrentAuthority(input.owner, grant.id)
  ) {
    throw new Error("selected Skill file read grant is revoked");
  }

  const snapshot = await readSnapshot(root, resource.path, true);
  const rootAfter = await lstat(root, { bigint: true });
  if (
    !rootAfter.isDirectory() ||
    rootAfter.isSymbolicLink() ||
    rootBefore.dev !== rootAfter.dev ||
    rootBefore.ino !== rootAfter.ino ||
    (await ownerIsRevoked(input.owner, grant.id)) ||
    !ownerHasCurrentAuthority(input.owner, grant.id)
  ) {
    throw new Error("selected Skill file read authority changed during capture");
  }
  return Object.freeze({
    text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes),
    rootDirectory: grant.directory,
    path: resource.path,
    grantId: grant.id,
    identity: snapshot.identity,
  });
}
