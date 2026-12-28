import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import nodePath, { dirname, isAbsolute, join, relative, sep } from "node:path";
import { type JournalScope } from "../../storage/journal.ts";
import { MAX_FILE_READ_BYTES, type FileReadRange } from "../file-read.ts";
import { type ManagedFileExecution, type ManagedFileResourceIdentity } from "./types.ts";
import {
  NATIVE_HOST,
  physicalPath,
  trueNames,
  windowsPathRefusal,
  type PathHost,
} from "../windows-paths.ts";

export const REVISION = /^sha256:[0-9a-f]{64}$/u;

// shortcut: per-path in-process locks; cross-process fencing needs an OS-supported primitive.
export const WRITE_TAILS = new Map<string, Promise<void>>();

export class RevokedManagedFileError extends Error {}

export class ExistingManagedFileError extends Error {}

export class ChangedManagedFileParentError extends Error {}

export class StaleManagedFileError extends Error {
  readonly revision: string;

  constructor(revision: string) {
    super("managed file changed before replacement");
    this.revision = revision;
  }
}

export function nonEmptyText(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    value.includes("\0")
  ) {
    throw new TypeError(`${label} must be a non-empty string up to 256 characters`);
  }
  return value;
}

export function hasOnlyKeys(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key)) &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function validateManagedFileReadRange(value: unknown): FileReadRange {
  if (!hasOnlyKeys(value, ["offset", "length"]))
    throw new TypeError("file read range contains missing or unsupported fields");
  const offset = value["offset"];
  const length = value["length"];
  if (
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > MAX_FILE_READ_BYTES ||
    !Number.isSafeInteger(offset + length)
  )
    throw new RangeError("file read range requires a non-negative safe offset and 1–65536 bytes");
  return Object.freeze({ offset, length });
}

export function relativeParts(
  value: unknown,
  label: string,
  allowRoot = false,
  path = nodePath,
): readonly string[] {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    path.isAbsolute(value)
  ) {
    throw new TypeError(`${label} must be a relative path`);
  }
  // Refused before any approval: such a name can forge lines of the card that asks about it.
  if (/[\p{Cc}\u2028\u2029]/u.test(value))
    throw new TypeError(
      `${label} must not contain control characters or line breaks; use a plain name`,
    );
  if (allowRoot && (value === "." || value === "./")) return [];
  const parts = value.split(/[\\/]/u);
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new TypeError(`${label} must not contain empty, dot, or parent segments`);
  }
  return parts;
}

export function inside(parent: string, child: string, path = nodePath): boolean {
  const childRelative = path.relative(parent, child);
  return (
    childRelative === "" ||
    (childRelative !== ".." &&
      !childRelative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(childRelative))
  );
}

export function digest(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function executionSnapshot(value: ManagedFileExecution): ManagedFileExecution {
  return Object.freeze({
    profileId: nonEmptyText(value.profileId, "profile id"),
    runId: nonEmptyText(value.runId, "run id"),
    generation: nonEmptyText(value.generation, "generation"),
    configRevision: nonEmptyText(value.configRevision, "configuration revision"),
  });
}

export function journalScopeSnapshot(value: JournalScope): JournalScope {
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: nonEmptyText(value.identity.runtimeId, "runtime id"),
      historyId: nonEmptyText(value.identity.historyId, "history id"),
      sessionId: nonEmptyText(value.identity.sessionId, "session id"),
    }),
    clientId: nonEmptyText(value.clientId, "client id"),
    submissionId: nonEmptyText(value.submissionId, "submission id"),
  });
}

export function filePath(
  root: string,
  value: unknown,
  host: PathHost = NATIVE_HOST,
): { readonly path: string; readonly relativePath: string } {
  const refuseWindowsForm = (candidate: unknown): void => {
    const refusal =
      host.windows && typeof candidate === "string" ? windowsPathRefusal(candidate) : undefined;
    if (refusal) throw new TypeError(refusal);
  };
  refuseWindowsForm(value);
  let parts = relativeParts(value, "file path", false, host.path);
  let path = host.path.resolve(root, ...parts);
  if (!inside(root, path, host.path) || path === root)
    throw new TypeError("file path must stay inside the managed root");
  if (host.windows) {
    refuseWindowsForm(path);
    parts = trueNames(host, root, parts);
    path = host.path.join(root, ...parts);
  }
  return { path, relativePath: parts.join("/") };
}

export function validateCall(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!hasOnlyKeys(input, keys)) {
    throw new TypeError("file tool arguments contain missing or unsupported fields");
  }
  return input;
}

export async function checkPathComponents(root: string, target: string): Promise<void> {
  const parts = relative(root, target).split(sep);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new TypeError("managed file tools do not follow symlinks");
    if (index < parts.length - 1 && !info.isDirectory()) {
      throw new TypeError("managed file path parent is not a directory");
    }
  }
}

export function resourceIdentity(value: {
  readonly dev: bigint;
  readonly ino: bigint;
}): ManagedFileResourceIdentity {
  // Some Windows file systems report no file id, and then two files cannot be told apart.
  if (value.ino === 0n && process.platform === "win32")
    throw new Error("this file system gives no file identity; managed file tools are unavailable");
  return Object.freeze({ device: String(value.dev), inode: String(value.ino) });
}

export function sameResource(
  left: ManagedFileResourceIdentity,
  right: ManagedFileResourceIdentity,
): boolean {
  return left.device === right.device && left.inode === right.inode;
}

// Different path spellings can resolve to one file, so existing-target writes lock by identity.
export function resourceLockKey(identity: ManagedFileResourceIdentity): string {
  return JSON.stringify(["resource", identity.device, identity.inode]);
}

export function pathLockKey(path: string): string {
  return JSON.stringify(["path", path]);
}

export function hasNodeErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export async function identifyResource(
  root: string,
  path: string,
): Promise<ManagedFileResourceIdentity> {
  await checkPathComponents(root, path);
  const stats = await lstat(path, { bigint: true });
  if (!stats.isFile()) throw new TypeError("managed file tools support regular files only");
  return resourceIdentity(stats);
}

export async function identifyParentDirectory(
  root: string,
  path: string,
): Promise<ManagedFileResourceIdentity> {
  const parent = dirname(path);
  await checkPathComponents(root, parent);
  const stats = await lstat(parent, { bigint: true });
  if (!stats.isDirectory()) throw new TypeError("managed file parent must be a directory");
  return resourceIdentity(stats);
}

export async function targetExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (hasNodeErrorCode(error, "ENOENT")) return false;
    throw error;
  }
}

export function checkText(value: unknown): { readonly text: string; readonly bytes: Buffer } {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new TypeError("replacement must be NUL-free UTF-8 text");
  }
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > MAX_FILE_READ_BYTES) {
    throw new RangeError(`replacement must not exceed ${MAX_FILE_READ_BYTES} bytes`);
  }
  if (new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) !== value) {
    throw new TypeError("replacement must be well-formed UTF-8 text");
  }
  return { text: value, bytes };
}

/** Folders whose files git or a package store links on purpose; a second name there is not suspect. */
const LINKING_FOLDERS = new Set([".git", "node_modules", ".pnpm", ".venv", "target"]);

/**
 * Whether a person confirms this file call even when a saved permission covers it: a write under
 * `.git/` or the settings folder changes what runs later, and a file with a second name (hard link)
 * may be a file from somewhere the permission does not reach.
 */
export function needsOwnConfirmation(path: string, operation: "read" | "write" | "edit"): boolean {
  const parts = path.split(sep).map((part) => part.toLowerCase());
  if (operation !== "read") {
    if (parts.includes(".git") || parts.includes(".sypi")) return true;
    const given = process.env["SYPI_HOME"];
    const home = given && isAbsolute(given) ? given : join(homedir(), ".sypi");
    // Windows: `path` is in the disk's spelling; the setting may not be.
    if (process.platform === "win32") {
      try {
        if (inside(physicalPath(NATIVE_HOST, home), path)) return true;
      } catch {
        return true;
      }
    } else if (path === home || path.startsWith(home + sep)) return true;
  }
  if (parts.some((part) => LINKING_FOLDERS.has(part))) return false;
  try {
    const stats = lstatSync(path);
    return stats.isFile() && stats.nlink > 1;
  } catch {
    return false;
  }
}

/**
 * A file path as a model may name it: relative to the workspace, or absolute with no empty, dot or
 * parent segment. Whether an absolute one lies inside a root the session added is the tools' call.
 */
export function validateManagedFilePath(value: unknown, label: string): void {
  if (typeof value === "string" && isAbsolute(value) && !value.includes("\0")) {
    if (
      value
        .split(/[\\/]/u)
        .slice(1)
        .every((part) => part !== "" && part !== "." && part !== "..")
    )
      return;
    throw new TypeError(`${label} must not contain empty, dot, or parent segments`);
  }
  relativeParts(value, label);
}

export {
  relativeParts as validateManagedFileRelativePath,
  checkText as validateManagedFileReplacement,
};
