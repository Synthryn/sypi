import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { Redactor } from "../redaction/redactor.ts";

/** What a file write would change, as one unified-diff hunk, shown with an approval request. */
export interface ApprovalPreview {
  /** `---`/`+++`/`@@` header lines, then the hunk; secrets masked, cut at the bounds below. */
  readonly patch: string;
  /** The lines the change adds and removes, counted before any cut. */
  readonly added: number;
  readonly removed: number;
  /** The hunk was cut at the line or size bound; the counts still describe the whole change. */
  readonly truncated: boolean;
}

/** Unchanged lines supplied around the change. */
const CONTEXT = 3;
/** Largest file read to work out a change, and the most hunk lines and characters kept. */
export const PREVIEW_MAX_FILE_BYTES = 1024 * 1024;
export const PREVIEW_MAX_LINES = 2000;
export const PREVIEW_MAX_CHARS = 200_000;

const linesOf = (text: string): string[] => {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

/** One hunk from `before` to `after` with the equal ends trimmed; `undefined` when they are equal. */
export function changePreview(
  path: string,
  before: string,
  after: string,
): ApprovalPreview | undefined {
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
  const kept: string[] = [];
  let chars = 0;
  for (const line of body) {
    if (kept.length >= PREVIEW_MAX_LINES || chars + line.length > PREVIEW_MAX_CHARS) break;
    kept.push(line);
    chars += line.length + 1;
  }
  const oldCount = oldEnd - start + tail;
  const newCount = newEnd - start + tail;
  return {
    patch: [
      `--- ${path}`,
      `+++ ${path}`,
      `@@ -${start + 1},${oldCount} +${start + 1},${newCount} @@`,
      ...kept,
    ].join("\n"),
    added: newEnd - head,
    removed: oldEnd - head,
    truncated: kept.length < body.length,
  };
}

const memo = new WeakMap<object, ApprovalPreview | null>();

/**
 * The change an approved write would make: the file as it is now against the replacement, worked
 * out once per request (so the request the client answers is the request it was shown). A file that
 * does not exist yet is a creation. Nothing when the file cannot be read, is too large, or is no
 * longer the revision the request was made against.
 */
export function approvalPreview(
  key: object,
  operation: string | undefined,
  target: {
    readonly path: string;
    readonly resourcePath: string;
    readonly expectedRevision?: string | null;
    readonly replacement: string;
  },
  redactor: Redactor,
): ApprovalPreview | undefined {
  const known = memo.get(key);
  if (known !== undefined) return known ?? undefined;
  const made =
    operation === undefined || operation === "read" ? undefined : compute(target, redactor);
  memo.set(key, made ?? null);
  return made;
}

function compute(
  target: {
    readonly path: string;
    readonly resourcePath: string;
    readonly expectedRevision?: string | null;
    readonly replacement: string;
  },
  redactor: Redactor,
): ApprovalPreview | undefined {
  let before = "";
  try {
    if (statSync(target.resourcePath).size > PREVIEW_MAX_FILE_BYTES) return undefined;
    const bytes = readFileSync(target.resourcePath);
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    // Only a content revision can be checked; a write bound to the file's identity is shown as it is.
    const revision = target.expectedRevision;
    if (typeof revision === "string" && revision.startsWith("sha256:") && revision !== digest)
      return undefined;
    before = bytes.toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
  }
  const preview = changePreview(target.path, before, target.replacement);
  return preview === undefined
    ? undefined
    : { ...preview, patch: redactor.patch("display", target.path, preview.patch) };
}
