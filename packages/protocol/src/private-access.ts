/**
 * Whether a file, folder or socket is private to the current user. Everything here that depends on
 * the platform stays here: Windows has no owner id or mode bits to ask, so it is refused.
 */

/** The current user's id; throws where ownership cannot be checked. */
export function userId(): number {
  if (process.platform === "win32" || process.getuid === undefined) {
    throw new Error(
      "SyPi cannot check on this system that its files are private to you (it needs POSIX user ownership); on Windows, use SyPi inside WSL2",
    );
  }
  return process.getuid();
}

export type AccessProblem = "another-user" | "open-to-others" | "owner-lacks-access";

const othersHaveAccess = (mode: number): boolean => (mode & 0o077) !== 0;

/** Whether group or world have any access; says nothing about who owns it. */
export function openToOthers(stat: { readonly mode: number }): boolean {
  userId();
  return othersHaveAccess(stat.mode);
}

/**
 * The first reason `stat` is not private, or undefined. `ownerBits` are the mode bits the owner
 * must have. Links and file types are the caller's to check, on a stat that did not follow them.
 */
export function accessProblem(
  stat: { readonly uid: number; readonly mode: number },
  ownerBits = 0,
): AccessProblem | undefined {
  if (stat.uid !== userId()) return "another-user";
  if (othersHaveAccess(stat.mode)) return "open-to-others";
  if ((stat.mode & ownerBits) !== ownerBits) return "owner-lacks-access";
  return undefined;
}
