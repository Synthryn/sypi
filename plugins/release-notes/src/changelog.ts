import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

const MAX_FILE = 1_000_000;
/** The host writes at most this much new text in one change. */
export const MAX_WRITE = 24 * 1024;

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** The changelog's text, or undefined when the file does not exist yet; only a plain file inside the workspace. */
export function readChangelog(
  workspace: string,
  file: string,
): { path: string; text: string | undefined } {
  const path = resolve(workspace, file);
  const rel = relative(workspace, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
    throw new Error(`${file} is outside the workspace`);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return { path, text: undefined };
  if (!info.isFile()) throw new Error(`${file} is not a regular file`);
  if (info.size > MAX_FILE) throw new Error(`${file} is too large`);
  const real = relative(realpathSync(workspace), realpathSync(dirname(path)));
  if (real.startsWith("..") || isAbsolute(real))
    throw new Error(`${file} is outside the workspace`);
  return { path, text: readFileSync(path, "utf8") };
}

export interface Placement {
  /** Text now in the file that is replaced (it occurs once), or undefined when `newText` is the whole file. */
  readonly oldText: string | undefined;
  readonly newText: string;
  /** The file after the change. */
  readonly next: string;
  /** Whether an existing section of the same version is replaced. */
  readonly replaces: boolean;
}

const count = (text: string, part: string) => text.split(part).length - 1;

/** `1.3.0` for `## [v1.3.0] - 2026-01-01`, `unreleased` for `## Unreleased`. */
export function keyOf(heading: string): string {
  const m = /^##\s+\[?([^\]\s]+)/u.exec(heading);
  return (m?.[1] ?? "").replace(/^v(?=\d)/iu, "").toLowerCase();
}

const headingsOf = (text: string) =>
  [...text.matchAll(/^## .*$/gmu)].map((m) => ({ start: m.index, key: keyOf(m[0]) }));

/**
 * Puts `section` (starting with its `## ` heading) into a changelog: replacing the section of the same
 * version, otherwise above the newest release (below an Unreleased section), otherwise at the end. The
 * change is expressed as one unique piece of old text for the host to replace, so a long changelog is
 * never rewritten whole.
 */
export function place(old: string, section: string): Placement {
  const key = keyOf(section);
  if (old.trim() === "") {
    const next = `# Changelog\n\n${section}\n`;
    return { oldText: undefined, newText: next, next, replaces: false };
  }
  const heads = headingsOf(old);
  const same = heads.findIndex((head) => head.key === key);
  if (same >= 0) {
    const start = heads[same]?.start ?? 0;
    const end = heads[same + 1]?.start ?? old.length;
    const oldText = old.slice(start, end);
    if (count(old, oldText) !== 1) throw new Error("The changelog holds this section twice.");
    const newText = `${section}${end < old.length ? "\n\n" : "\n"}`;
    return {
      oldText,
      newText,
      next: old.slice(0, start) + newText + old.slice(end),
      replaces: true,
    };
  }
  const above = heads.find((head) => head.key !== "unreleased")?.start;
  if (above !== undefined) {
    let end = old.indexOf("\n", above);
    end = end < 0 ? old.length : end;
    let oldText = old.slice(above, end);
    while (count(old, oldText) > 1 && end < old.length) {
      const more = old.indexOf("\n", end + 1);
      end = more < 0 ? old.length : more;
      oldText = old.slice(above, end);
    }
    const newText = `${section}\n\n${oldText}`;
    return {
      oldText,
      newText,
      next: old.slice(0, above) + newText + old.slice(end),
      replaces: false,
    };
  }
  // No older release: append after the last line.
  const body = old.trimEnd();
  let start = body.lastIndexOf("\n") + 1;
  let oldText = body.slice(start);
  while (count(old, oldText) > 1 && start > 0) {
    start = start >= 2 ? body.lastIndexOf("\n", start - 2) + 1 : 0;
    oldText = body.slice(start);
  }
  const tail = old.slice(body.length);
  const newText = `${oldText}\n\n${section}${tail.includes("\n") ? "" : "\n"}`;
  return { oldText, newText, next: old.slice(0, start) + newText + tail, replaces: false };
}

/** The change as one unified-diff hunk with `context` unchanged lines around it; "" when nothing changes. */
export function unifiedDiff(name: string, old: string | undefined, next: string, context: number) {
  const a = (old ?? "").split("\n");
  const b = next.split("\n");
  if (old === next) return "";
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  const before = a.slice(Math.max(0, prefix - context), prefix);
  const after = a.slice(a.length - suffix, a.length - suffix + Math.min(context, suffix));
  const removed = a.slice(prefix, a.length - suffix);
  const added = b.slice(prefix, b.length - suffix);
  const first = prefix - before.length + 1;
  return [
    old === undefined ? "--- /dev/null" : `--- a/${name}`,
    `+++ b/${name}`,
    `@@ -${first},${before.length + removed.length + after.length} +${first},${before.length + added.length + after.length} @@`,
    ...before.map((l) => ` ${l}`),
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    ...after.map((l) => ` ${l}`),
  ].join("\n");
}
