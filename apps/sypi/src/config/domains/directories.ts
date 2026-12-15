import { textTable, textValues, type TextValues } from "../text-table.ts";
import type { SettingDefinition } from "../registry.ts";

const UI = { tab: "Behaviour", group: "Added directories" } as const;

const DIRECTORIES_TEXT = textTable("directories", UI, {
  title: ["Folders in this session", "Sheet title", "Heading of the `/dirs` sheet."],
  workspace: [
    "Workspace",
    "Workspace label",
    "Label of the workspace's own directory in the list.",
  ],
  workingHeading: [
    "Working folder",
    "Working folder heading",
    "Heading above the workspace's own directory in the `/dirs` sheet.",
  ],
  addedHeading: [
    "Also readable",
    "Added folders heading",
    "Heading above the directories added to the workspace in the `/dirs` sheet.",
  ],
  hint: [
    "Add another with /add-dir <path>. A removal applies from the next message.",
    "Hint",
    "Line under the list of added directories.",
  ],
  empty: [
    "No added directories. Add one with /add-dir <path>.",
    "Empty list",
    "Shown when the workspace has no added directories.",
  ],
  usage: ["usage: /add-dir <path>", "Usage", "Reply to `/add-dir` typed without a path."],
  added: [
    "Added {path}. Files in it are read and written by absolute path.",
    "Added notice",
    "Notice after adding a directory; {path} is the directory.",
  ],
  warning: [
    "Warning: {reason}",
    "Broad root warning",
    "Line after the added notice, and beside the root in `/dirs`, when a root is far broader than one project; {reason} is the runtime's words.",
  ],
  removed: [
    "Removed {path}. Messages sent from now on no longer reach it.",
    "Removed notice",
    "Notice after removing a directory; {path} is the directory.",
  ],
  inWorkspace: [
    "{path} is already part of the workspace",
    "Already in the workspace",
    "Reason when the directory is the workspace or inside it; {path} is the directory.",
  ],
  failed: [
    "Could not change the directories: {reason}",
    "Failure",
    "Notice when a change was refused; {reason} is the runtime's words.",
  ],
  unavailable: [
    "This runtime cannot hold added directories",
    "Unavailable",
    "Notice when the connected runtime has no support for added directories.",
  ],
  remove: ["Remove", "Remove button", "Accessible name of the button that removes a directory."],
  close: ["Close", "Close button", "Closes the `/dirs` sheet."],
});

export const DIRECTORIES_SETTINGS = Object.values(DIRECTORIES_TEXT);

export type DirectoriesConfig = TextValues<typeof DIRECTORIES_TEXT>;

export function directoriesConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): DirectoriesConfig {
  return textValues(DIRECTORIES_TEXT, get);
}
