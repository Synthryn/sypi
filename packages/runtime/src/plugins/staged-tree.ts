import { createHash } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Lists a staged package with a digest per file, sealing it read-only or checking the seal. Windows has
 * no mode bits: folders cannot be sealed there and a file shows only read-only, so what is verified is
 * that flag, the entry kinds and the content digests.
 */
export function stagedTree(directory: string, windows: boolean, seal = false): string[] {
  if (seal) chmodSync(directory, 0o500);
  else if (!windows && (lstatSync(directory).mode & 0o7777) !== 0o500)
    throw new Error("immutable staged package differs");
  const result: string[] = [];
  for (const name of readdirSync(directory).toSorted()) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      result.push(
        `${name}/`,
        ...stagedTree(path, windows, seal).map((entry) => `${name}/${entry}`),
      );
    } else if (stat.isFile() && stat.nlink === 1) {
      const mode = 0o400 | (stat.mode & 0o100);
      if (seal) chmodSync(path, mode);
      else if (windows ? (stat.mode & 0o222) !== 0 : (stat.mode & 0o7777) !== mode)
        throw new Error("immutable staged package differs");
      result.push(
        `${name}:${mode}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`,
      );
    } else throw new Error("unsupported staged entry");
  }
  return result;
}

/** One digest for everything in a staged package; throws when its seal is broken. */
export const stagedContents = (directory: string): string =>
  `sha256:${createHash("sha256")
    .update(JSON.stringify(stagedTree(directory, process.platform === "win32")))
    .digest("hex")}`;
