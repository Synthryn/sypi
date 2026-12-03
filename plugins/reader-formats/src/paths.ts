import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

/** A file the reader cannot make sense of (wrong format, damaged, unsupported): answered as a result, not a failure. */
export class Unsupported extends Error {}

/** The path names nothing, or no regular file: a longer address path may still reach a file below it. */
export class NotFile extends Error {}

export interface Located {
  readonly abs: string;
  readonly rel: string;
  readonly size: number;
}

/** Resolves a user path to a regular file inside the workspace; symlinks are followed before the containment check. */
export function locate(workspace: string, input: unknown, maxBytes: number): Located {
  if (
    typeof input !== "string" ||
    input.length === 0 ||
    input.length > 4096 ||
    input.includes("\0")
  )
    throw new Error("path must be a non-empty string");
  const root = realpathSync(workspace);
  let abs: string;
  try {
    abs = realpathSync(resolve(root, input));
  } catch {
    throw new NotFile(`No such file: ${input}`);
  }
  const rel = relative(root, abs);
  // The workspace root is a folder, not an escape: a longer address path may still reach a file below it.
  if (rel === "") throw new NotFile(`Not a regular file: ${input}`);
  if (rel.startsWith("..") || isAbsolute(rel))
    throw new Error("Path must stay inside the workspace");
  const stat = statSync(abs);
  if (!stat.isFile()) throw new NotFile(`Not a regular file: ${rel}`);
  if (stat.size > maxBytes)
    throw new Error(`${rel} is ${stat.size} bytes; the limit is ${maxBytes} bytes`);
  return { abs, rel, size: stat.size };
}
