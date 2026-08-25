/**
 * Directory listing that fails closed: a read that fails for a reason other
 * than "the directory is gone" must not resolve to the same empty result as
 * a directory that genuinely holds nothing.
 */
import { readdirSync, type Dirent } from "node:fs";

function isBenignMissingDirError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { readonly code?: unknown }).code
      : undefined;
  // The directory vanished between the caller's existence check and this
  // read: same as "doesn't exist", not a failure to look.
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Lists a directory's entries, or fails closed and says why. Any failure
 * beyond the directory having vanished (most commonly EACCES) is reported
 * through onWarning rather than swallowed, so it cannot be mistaken for an
 * empty directory.
 */
export function readDirEntriesOrWarn(
  dir: string,
  onWarning: ((message: string) => void) | undefined,
): Dirent[] | undefined {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (isBenignMissingDirError(error)) return undefined;
    const message = error instanceof Error ? error.message : String(error);
    onWarning?.(`package-resources: could not read directory ${dir}: ${message}`);
    return undefined;
  }
}
