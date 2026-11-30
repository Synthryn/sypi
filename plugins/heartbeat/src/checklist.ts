import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export const CHECKLIST_CHARS = 8000;

export interface Checklist {
  /** The file that was read; empty when none was found. */
  readonly path: string;
  /** Its text (at most `CHECKLIST_CHARS`); empty when none was found or the file is blank. */
  readonly text: string;
  /** One line for the panel. */
  readonly line: string;
}

/** The places a setting names: `~/` is the home folder, a relative path is tried in the workspace and then the data folder. */
export function candidates(setting: string, workspace: string, dataDir: string): string[] {
  if (setting.startsWith("~/")) return [join(homedir(), setting.slice(2))];
  return isAbsolute(setting) ? [setting] : [join(workspace, setting), join(dataDir, setting)];
}

export function loadChecklist(setting: string, workspace: string, dataDir: string): Checklist {
  const places = candidates(setting, workspace, dataDir);
  for (const path of places) {
    try {
      if (!statSync(path).isFile()) continue;
      const text = readFileSync(path, "utf8").trim().slice(0, CHECKLIST_CHARS);
      return {
        path,
        text,
        line:
          text === ""
            ? `Checklist: ${path} is empty; no check-in runs until it has text.`
            : `Checklist: ${path}`,
      };
    } catch {
      // Try the next place.
    }
  }
  return {
    path: "",
    text: "",
    line: `Checklist: ${setting} was not found (looked in ${places.join(", ")}); no check-in runs until it exists.`,
  };
}
