import { randomUUID } from "node:crypto";
import { linkSync, renameSync, unlinkSync } from "node:fs";

/**
 * Moves a damaged file to `<file>.bad-<time>` and returns that path. The file is first taken by an
 * atomic rename to a unique name, so a good file another process writes to the same path afterwards
 * is never removed; the final name is then taken with a link, which never replaces a copy set aside
 * earlier. If linking fails for another reason the damaged bytes stay at `<file>.held-<id>`.
 */
export function setAside(file: string): string {
  const held = `${file}.held-${randomUUID()}`;
  renameSync(file, held);
  for (let n = 0; ; n++) {
    const aside = `${file}.bad-${Date.now()}${n === 0 ? "" : `-${n}`}`;
    try {
      linkSync(held, aside);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    unlinkSync(held);
    return aside;
  }
}
