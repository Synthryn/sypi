import { isAbsolute } from "node:path";

/** Most extra roots one session can hold; each costs a confinement check per file call. */
export const MAX_ADDED_DIRECTORIES = 16;
const MAX_PATH_LENGTH = 4096;

export const NO_DIRECTORIES = "[]";

/**
 * The directories a session added to its workspace, as the profile stores them: a JSON array of
 * absolute paths. `undefined` when the text is anything else, so a damaged value is refused rather
 * than silently widening or narrowing what the agent may touch.
 */
export function parseDirectorySetting(text: string): readonly string[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(value) ||
    value.length > MAX_ADDED_DIRECTORIES ||
    !value.every(
      (path) =>
        typeof path === "string" &&
        path.length > 0 &&
        path.length <= MAX_PATH_LENGTH &&
        isAbsolute(path) &&
        !path.includes("\0"),
    ) ||
    new Set(value).size !== value.length
  )
    return undefined;
  return Object.freeze([...(value as string[])]);
}

/** What the model is told so it can address the added roots (relative paths still mean the workspace). */
export const withDirectories = (
  instructions: string,
  directories: readonly string[] | undefined,
): string => {
  if (directories === undefined || directories.length === 0) return instructions;
  const note = [
    "Added directories are part of this session's workspace. Read, search, edit and write files in them by absolute path; a relative path still means the workspace root.",
    ...directories.map((directory) => `- ${directory}`),
  ].join("\n");
  return instructions === "" ? note : `${instructions}\n\n${note}`;
};
