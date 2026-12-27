import { realpathSync } from "node:fs";

/**
 * The physical path of an existing file or folder, spelled one way everywhere. On Windows
 * `realpathSync` keeps short names (`RUNNER~1`) and the letter case it was given, while the
 * asynchronous `realpath` and Git report the disk's own spelling, so the two would not match.
 */
export const realPath = (path: string): string =>
  process.platform === "win32" ? realpathSync.native(path) : realpathSync(path);
