import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const CHECKLIST_CHARS = 8000;

/** A workspace file the person has not approved, with all of the text a check-in would use. */
export interface Pending {
  readonly path: string;
  readonly hash: string;
  readonly text: string;
}

export interface Checklist {
  /** The file that was read; empty when none was found. */
  readonly path: string;
  /** Its text (at most `CHECKLIST_CHARS`); empty when none was found or the file is blank. */
  readonly text: string;
  /** One line for the panel. */
  readonly line: string;
  /** A workspace file that is new or changed since the person approved one: not used until approved. */
  readonly pending?: Pending;
}

/** The places a setting names: `~/` is the home folder, a relative path is tried in the workspace and then the data folder. */
function candidates(setting: string, workspace: string, dataDir: string): string[] {
  if (setting.startsWith("~/")) return [join(homedir(), setting.slice(2))];
  return isAbsolute(setting) ? [setting] : [join(workspace, setting), join(dataDir, setting)];
}

export function loadChecklist(
  setting: string,
  workspace: string,
  dataDir: string,
  approved: string,
): Checklist {
  const places = candidates(setting, workspace, dataDir);
  // The relative workspace place comes with whatever was cloned, so its text needs the person's yes.
  const untrusted = places.length > 1 ? places[0] : undefined;
  let pending: Checklist["pending"];
  const asked = () =>
    pending === undefined
      ? ""
      : ` ${pending.path} is new or changed and is not used until you read and approve it (/heartbeat approve).`;
  for (const path of places) {
    try {
      if (!statSync(path).isFile()) continue;
      const text = readFileSync(path, "utf8").trim().slice(0, CHECKLIST_CHARS);
      if (path === untrusted && text !== "") {
        const hash = createHash("sha256").update(text).digest("hex");
        if (hash !== approved) {
          pending = { path, hash, text };
          continue;
        }
      }
      return {
        path,
        text,
        line:
          (text === ""
            ? `Checklist: ${path} is empty; no check-in runs until it has text.`
            : `Checklist: ${path}`) + asked(),
        ...(pending === undefined ? {} : { pending }),
      };
    } catch {
      // Try the next place.
    }
  }
  return {
    path: "",
    text: "",
    line:
      pending === undefined
        ? `Checklist: ${setting} was not found (looked in ${places.join(", ")}); no check-in runs until it exists.`
        : `Checklist:${asked()}`,
    ...(pending === undefined ? {} : { pending }),
  };
}
