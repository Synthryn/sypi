import { constants, copyFileSync, unlinkSync } from "node:fs";

/**
 * Moves a damaged file to `<file>.bad-<time>` and returns that path. The name is taken with an
 * exclusive copy, so a copy set aside earlier is never replaced.
 */
export function setAside(file: string): string {
  for (let n = 0; ; n++) {
    const aside = `${file}.bad-${Date.now()}${n === 0 ? "" : `-${n}`}`;
    try {
      copyFileSync(file, aside, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    unlinkSync(file);
    return aside;
  }
}
