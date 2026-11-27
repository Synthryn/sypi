import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** The client records its resolved user themes folder here; the runtime hands it to the theme pack. */
export const USER_THEMES_FILE = "user-themes.json";

/** The recorded themes folder, or undefined when none was recorded or it is not an absolute path. */
export function userThemesDirectory(stateDirectory: string): string | undefined {
  let recorded: unknown;
  try {
    recorded = JSON.parse(readFileSync(join(stateDirectory, USER_THEMES_FILE), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof recorded !== "object" || recorded === null || !("directory" in recorded)) {
    return undefined;
  }
  const { directory } = recorded;
  return typeof directory === "string" && isAbsolute(directory) && !directory.includes("\0")
    ? directory
    : undefined;
}
