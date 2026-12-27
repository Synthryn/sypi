/**
 * Windows looks for a program given by name in the working folder before PATH, so a project holding
 * its own `git.exe` would have it run. This variable turns that off for this process and, where it is
 * passed on, for its children.
 */
export const PATH_ONLY_LOOKUP = { NoDefaultCurrentDirectoryInExePath: "1" } as const;

/** Call before the process starts any other. */
export function findProgramsOnPathOnly(): void {
  if (process.platform === "win32") Object.assign(process.env, PATH_ONLY_LOOKUP);
}
