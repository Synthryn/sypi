import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { ApprovalDiff } from "../state/entities.ts";

/** Context lines supplied around the change; the diff view trims them to the user's own setting. */
const CONTEXT = 3;
/** Largest file the dock reads to show a change, and most diff lines it keeps. */
const MAX_BYTES = 1024 * 1024;
const MAX_LINES = 2000;

const linesOf = (text: string): string[] => {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

/** One hunk, as a unified diff, from `before` to `after` with the unchanged ends trimmed; `undefined` if equal. */
export function changeDiff(path: string, before: string, after: string): ApprovalDiff | undefined {
  const old = linesOf(before);
  const next = linesOf(after);
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) head++;
  let oldEnd = old.length;
  let newEnd = next.length;
  while (oldEnd > head && newEnd > head && old[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (oldEnd === head && newEnd === head) return undefined;
  const start = Math.max(0, head - CONTEXT);
  const tail = Math.min(CONTEXT, old.length - oldEnd);
  const body = [
    ...old.slice(start, head).map((line) => ` ${line}`),
    ...old.slice(head, oldEnd).map((line) => `-${line}`),
    ...next.slice(head, newEnd).map((line) => `+${line}`),
    ...old.slice(oldEnd, oldEnd + tail).map((line) => ` ${line}`),
  ];
  const oldCount = oldEnd - start + tail;
  const newCount = newEnd - start + tail;
  const patch = [
    `--- ${path}`,
    `+++ ${path}`,
    `@@ -${start + 1},${oldCount} +${start + 1},${newCount} @@`,
    ...body.slice(0, MAX_LINES),
  ].join("\n");
  return { patch, added: newEnd - head, removed: oldEnd - head };
}

/**
 * The change an approved write would make: the file as it is now against the replacement. A file
 * that does not exist yet is a creation. Nothing when the file cannot be read, is too large, or is
 * not the revision the request was made against.
 */
export function editDiff(
  path: string,
  resourcePath: string,
  expectedRevision: string,
  replacement: string,
): ApprovalDiff | undefined {
  try {
    if (statSync(resourcePath).size > MAX_BYTES) return undefined;
    const bytes = readFileSync(resourcePath);
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    // Only a content revision can be checked; a write bound to the file's identity is shown as it is.
    if (expectedRevision.startsWith("sha256:") && expectedRevision !== digest) return undefined;
    return changeDiff(path, bytes.toString("utf8"), replacement);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? changeDiff(path, "", replacement)
      : undefined;
  }
}
