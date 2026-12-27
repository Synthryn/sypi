import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { ReviewHunk } from "./model.ts";
import { realPath } from "../../../../../packages/protocol/src/real-path.ts";

/** Most characters of either side of a change, and bytes of a file a revert will rewrite. */
const MAX_SIDE = 12_000;
const MAX_FILE = 1_000_000;
/** What the runtime saves in place of a credential (`DEFAULT_MASK`, or a numbered placeholder). */
const MASKED = /\[redacted(?::\d+)?\]/u;

/** A revert worked out against the file as it is now; `digest` names that exact text. */
export interface RevertPlan {
  readonly path: string;
  readonly digest: string;
  readonly mode: number;
  readonly next: string;
  /** The change made the file and nothing else is in it: undoing it deletes the file. */
  readonly remove: boolean;
}

/**
 * The file's text, mode and real path, or why it cannot be used: only plain, small files inside the
 * workspace. Everything after the workspace check goes through the resolved path, and the file read
 * must still be the one that path names when the read is done.
 */
function readPlain(workspace: string, file: string): { path: string; text: string; mode: number } {
  const requested = resolve(workspace, file);
  const root = realPath(workspace);
  const rel = relative(workspace, requested);
  if (file.includes("\0") || rel === "" || rel.startsWith("..") || isAbsolute(rel))
    throw new Error(`${file}: outside the workspace. Nothing was written.`);
  const info = lstatSync(requested, { throwIfNoEntry: false });
  if (!info) throw new Error(`${file}: the file no longer exists. Nothing was written.`);
  if (!info.isFile()) throw new Error(`${file}: not a regular file. Nothing was written.`);
  const path = realPath(requested);
  const inside = relative(root, path);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error(`${file}: outside the workspace. Nothing was written.`);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) throw new Error(`${file}: not a regular file. Nothing was written.`);
    if (opened.size > MAX_FILE)
      throw new Error(`${file}: too large to rewrite. Nothing was written.`);
    const buffer = Buffer.allocUnsafe(opened.size + 1);
    let used = 0;
    for (let n = 1; n > 0 && used < buffer.length; used += n)
      n = readSync(fd, buffer, used, buffer.length - used, null);
    // As numbers, Windows file ids round and a swapped file can look like the original.
    const held = fstatSync(fd, { bigint: true });
    const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (used > opened.size || now?.dev !== held.dev || now.ino !== held.ino)
      throw new Error(`${file}: the file changed while it was read. Nothing was written.`);
    const bytes = buffer.subarray(0, used);
    // A byte that is not UTF-8 decodes to U+FFFD and would be written back as one.
    if (!isUtf8(bytes)) throw new Error(`${file}: not valid UTF-8 text. Nothing was written.`);
    return { path, text: bytes.toString("utf8"), mode: opened.mode & 0o777 };
  } finally {
    closeSync(fd);
  }
}

/**
 * The file as it would be with `hunk` undone. The text the change left (`after`, whole lines) must
 * be in the file exactly once: if not, the file changed since the edit, and a revert never guesses
 * where a change went. A change that only added lines is reverted by removing those lines and one
 * line break, so no blank line is left behind.
 */
export function planRevert(workspace: string, file: string, hunk: ReviewHunk): RevertPlan {
  const { before: was, after: now } = hunk;
  if (now.length > MAX_SIDE || was.length > MAX_SIDE)
    throw new Error(`${file}: the change is too large to revert. Nothing was written.`);
  // Writing the saved text back would put the mask where the credential was.
  if (MASKED.test(was) || MASKED.test(now))
    throw new Error(
      `${file}: the saved change contains "[redacted]", which is also how credentials are hidden, so its old text cannot be trusted. Nothing was written.`,
    );
  const { path, text, mode } = readPlain(workspace, file);
  const at = text.indexOf(now);
  const end = at + now.length;
  if (
    at < 0 ||
    text.indexOf(now, at + 1) >= 0 ||
    !(at === 0 || text[at - 1] === "\n") ||
    !(end === text.length || text[end] === "\n")
  )
    throw new Error(
      `${file}: the file changed since the edit; the change is not there once. Nothing was written.`,
    );
  let from = at;
  let to = end;
  if (was === "" && text[end] === "\n") to += 1;
  else if (was === "" && at > 0) from -= 1;
  return {
    path,
    digest: createHash("sha256").update(text).digest("hex"),
    mode,
    next: `${text.slice(0, from)}${was}${text.slice(to)}`,
    remove: hunk.created && text.slice(0, from) === "" && text.slice(to) === "",
  };
}

/** Writes the plan by renaming a temporary file over the target, so a failure leaves no half file. */
export function writeRevert(plan: RevertPlan): void {
  if (plan.remove) return unlinkSync(plan.path);
  const temporary = `${plan.path}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    const fd = openSync(temporary, "wx", plan.mode);
    try {
      fchmodSync(fd, plan.mode); // the mode given to open went through the umask
      writeFileSync(fd, plan.next);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, plan.path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // never created
    }
    throw error;
  }
}
