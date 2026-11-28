import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

/** Most bytes of either side of a change, and of a file this package will rewrite. */
export const MAX_SIDE = 12_000;
export const MAX_FILE = 1_000_000;

export const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** What the person asked to undo: the file, the text it holds now, and the text it should hold again. */
export interface Revert {
  readonly path: string;
  readonly now: string;
  readonly was: string;
}

/** The command's argument as a request, or why it is not one. */
export function parseRevert(text: string): Revert {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("The argument is not a change to revert.");
  }
  const { path, now, was } = (value ?? {}) as Record<string, unknown>;
  if (typeof path !== "string" || path === "" || typeof now !== "string" || typeof was !== "string")
    throw new Error("The argument is not a change to revert.");
  if (now === "")
    throw new Error(`${path}: the change has no text to find it by. Nothing was written.`);
  if (now.length > MAX_SIDE || was.length > MAX_SIDE)
    throw new Error(`${path}: the change is too large to revert. Nothing was written.`);
  return { path, now, was };
}

/** The file's text, or the reason it cannot be used: only plain, small files inside the workspace. */
export function readPlain(workspace: string, file: string): { path: string; text: string } {
  const path = resolve(workspace, file);
  const rel = relative(workspace, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
    throw new Error(`${file}: outside the workspace. Nothing was written.`);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) throw new Error(`${file}: the file no longer exists. Nothing was written.`);
  if (!info.isFile()) throw new Error(`${file}: not a regular file. Nothing was written.`);
  if (info.size > MAX_FILE) throw new Error(`${file}: too large to rewrite. Nothing was written.`);
  return { path, text: readFileSync(path, "utf8") };
}

/**
 * The one place of `text` that holds the change as it was made (`now`, whole lines), and the text
 * the file write replaces there. Refuses when it is not there exactly once: the file has changed
 * since, and a revert must not guess where the change went.
 */
export function placeOf(
  file: string,
  text: string,
  { now, was }: Revert,
): { readonly oldText: string; readonly newText: string } {
  const at = text.indexOf(now);
  const aligned =
    at >= 0 &&
    (at === 0 || text[at - 1] === "\n") &&
    (at + now.length === text.length || text[at + now.length] === "\n");
  if (at < 0 || text.indexOf(now, at + 1) >= 0 || !aligned)
    throw new Error(
      `${file}: the file changed since the edit; the change is not there once. Nothing was written.`,
    );
  if (was !== "") return { oldText: now, newText: was };
  // A change that only added lines: the lines go, with one line break so no blank line is left.
  if (text[at + now.length] === "\n") return { oldText: `${now}\n`, newText: "" };
  return at > 0 ? { oldText: `\n${now}`, newText: "" } : { oldText: now, newText: "" };
}
