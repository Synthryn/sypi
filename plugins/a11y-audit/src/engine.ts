import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export interface Engine {
  readonly name: string;
  readonly executable: string;
}

/** A refusal the person can act on: nothing was audited, and why. */
export class Refusal extends Error {}

const APPLICATIONS: readonly (readonly [string, string])[] = [
  ["Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  ["Chromium", "/Applications/Chromium.app/Contents/MacOS/Chromium"],
  ["Microsoft Edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  ["Brave", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
];
const COMMANDS: readonly (readonly [string, string])[] = [
  ["Google Chrome", "google-chrome"],
  ["Google Chrome", "google-chrome-stable"],
  ["Chromium", "chromium"],
  ["Chromium", "chromium-browser"],
  ["Microsoft Edge", "microsoft-edge"],
  ["Brave", "brave-browser"],
];
export const SEARCH_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
export const INSTALL_HINT =
  "Install Google Chrome, Chromium, Microsoft Edge or Brave, or set the engine setting to its executable. Nothing is downloaded for you.";

const runnable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The configured executable, else the first installed Chromium-family browser; never a download. */
export function detectEngine(configured: string, folders: readonly string[]): Engine | undefined {
  if (configured !== "")
    return runnable(configured)
      ? { name: "configured browser", executable: configured }
      : undefined;
  for (const [name, executable] of APPLICATIONS)
    if (runnable(executable)) return { name, executable };
  const path = [...folders, ...SEARCH_PATH.split(delimiter)];
  for (const [name, command] of COMMANDS)
    for (const directory of path) {
      const executable = join(directory, command);
      if (runnable(executable)) return { name, executable };
    }
  return undefined;
}
