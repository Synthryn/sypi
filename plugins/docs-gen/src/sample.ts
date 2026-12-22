import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { DocsError } from "./host.ts";

export class MissingFileError extends DocsError {}

export interface Sample {
  /** The workspace-relative path as the person wrote it. */
  readonly label: string;
  readonly path: string;
  readonly text: string;
  /** The file is longer than the bytes read. */
  readonly truncated: boolean;
  /** SHA-256 of the whole file, as `workspace.write` expects it. */
  readonly digest: string;
  /** The bytes are not valid UTF-8, so writing the text back would change them. */
  readonly lossy: boolean;
}

/** The entry a workspace-relative label names, checked to lie inside the workspace. */
export function locate(workspace: string, label: string) {
  const full = resolve(workspace, label);
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new MissingFileError(`Nothing at ${label} in the workspace.`);
  }
  const inside = relative(realpathSync(workspace), real);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new DocsError("Only files inside the workspace can be used.");
  return { full, real, info: statSync(real) };
}

/** Reads at most `limit` bytes of a regular file that really lies inside the workspace. */
export function readSample(workspace: string, label: string, limit: number): Sample {
  const { full, real, info } = locate(workspace, label);
  if (!info.isFile()) throw new DocsError(`${label} is not a regular file.`);
  const fd = openSync(real, "r");
  const buffer = Buffer.alloc(Math.min(info.size, limit));
  try {
    readSync(fd, buffer, 0, buffer.length, 0);
  } finally {
    closeSync(fd);
  }
  const text = buffer.toString("utf8");
  const truncated = info.size > buffer.length;
  return {
    label,
    path: full,
    text,
    truncated,
    digest: truncated ? "" : createHash("sha256").update(buffer).digest("hex"),
    lossy: !truncated && Buffer.byteLength(text) !== buffer.length,
  };
}

/** `readSample`, or undefined when nothing is at `label` yet. */
export function readExisting(workspace: string, label: string, limit: number): Sample | undefined {
  try {
    return readSample(workspace, label, limit);
  } catch (error) {
    if (error instanceof MissingFileError) return undefined;
    throw error;
  }
}
