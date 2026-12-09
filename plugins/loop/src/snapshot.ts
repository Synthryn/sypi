import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A file as the ratchet saw it; `text` is absent for files it could not restore (binary, over 1 MiB). */
export interface Entry {
  readonly digest: string;
  readonly text?: string;
}
export type Snapshot = Map<string, Entry>;

export const WRITE_LIMIT = 1_048_576;
const MAX_FILES = 5000;
const MAX_BYTES = 128 * 1024 * 1024;
/** Folders that hold other tools' output; the ratchet neither saves nor restores what is inside. */
const SKIPPED = new Set([".git", "node_modules", "dist", "build", "target", ".venv", ".sypi"]);

/** The workspace's regular files by relative path; throws when it is too large to snapshot. */
export function scan(root: string): Snapshot {
  const found: Snapshot = new Map();
  let bytes = 0;
  const walk = (relative: string): void => {
    for (const item of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === "" ? item.name : `${relative}/${item.name}`;
      if (item.isDirectory()) {
        if (!SKIPPED.has(item.name)) walk(path);
      } else if (item.isFile() && !lstatSync(join(root, path)).isSymbolicLink()) {
        if (found.size >= MAX_FILES)
          throw new Error(`The workspace has more than ${MAX_FILES} files; too many to snapshot.`);
        const buffer = readFileSync(join(root, path));
        bytes += buffer.length;
        if (bytes > MAX_BYTES) throw new Error("The workspace is too large to snapshot.");
        const text = buffer.toString("utf8");
        const restorable =
          buffer.length <= WRITE_LIMIT && Buffer.byteLength(text) === buffer.length;
        const digest = createHash("sha256").update(buffer).digest("hex");
        found.set(path, restorable ? { digest, text } : { digest });
      }
    }
  };
  walk("");
  return found;
}

export interface Changes {
  readonly modified: string[];
  readonly added: string[];
  readonly deleted: string[];
}

/** What differs between two snapshots, by path. */
export function diff(before: Snapshot, after: Snapshot): Changes {
  const changes: Changes = { modified: [], added: [], deleted: [] };
  for (const [path, entry] of after) {
    const was = before.get(path);
    if (!was) changes.added.push(path);
    else if (was.digest !== entry.digest) changes.modified.push(path);
  }
  for (const path of before.keys()) if (!after.has(path)) changes.deleted.push(path);
  return changes;
}
