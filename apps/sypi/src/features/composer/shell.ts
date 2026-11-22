/** The configured skill folders as a list; blanks are dropped. */
export const skillRoots = (setting: string): string[] =>
  setting
    .split(",")
    .map((root) => root.trim())
    .filter((root) => root !== "");
