import { isAbsolute, join } from "node:path";
import {
  boolSetting,
  intSetting,
  objectSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";
import { chosenFolders, switchSetting, type FolderSwitches } from "./switches.ts";

const UI = { tab: "Interface", group: "Prompt templates" } as const;

const promptsEnabled = boolSetting({
  id: "prompts.enabled",
  default: true,
  description:
    "The saved prompts plugin: each prompt as a /command, the /prompts manager and its palette entry. Off removes them.",
  ui: { ...UI, label: "Enabled" },
});
// A repository's own settings must not redirect where prompts are read and written.
export const promptsDirectory = sensitive(
  textSetting({
    id: "prompts.directory",
    default: "",
    empty: true,
    description: "Folder of your own saved prompts (*.md); empty means prompts/ in the SyPi home.",
    ui: { ...UI, label: "Folder" },
  }),
);
export const promptsExtraDirectories = sensitive(
  objectSetting<readonly string[]>({
    id: "prompts.extraDirectories",
    default: [],
    description:
      "More folders of saved prompts (*.md), by absolute path, read after your own folder: a prompt there is a /command too, but one with the same name in your folder wins. At most 8.",
    ui: { ...UI, label: "More folders" },
    parse: (value) =>
      Array.isArray(value) &&
      value.length <= 8 &&
      value.every((path) => typeof path === "string" && path.length <= 1024 && isAbsolute(path))
        ? { value: [...(value as string[])] }
        : { error: "must be a list of at most 8 absolute folder paths" },
  }),
);
/** Prompt folders other setups keep; each is read in the workspace and in the home folder. */
export const FOREIGN_FOLDERS = [
  ".claude/commands",
  ".codex/prompts",
  ".opencode/commands",
  ".agents/commands",
] as const;
export const foreignDirs = switchSetting({
  id: "commands.foreignDirs",
  folders: FOREIGN_FOLDERS,
  on: true,
  description:
    "Saved prompts kept in these folders, in the workspace and in your home folder, also become /commands, each folder switched on or off. They are read as plain prompt text (*.md): front matter and $ARGUMENTS work as in your own prompts; a prompt in your own folders wins a name clash.",
  ui: { ...UI, label: "Other prompt folders" },
});
const width = intSetting({
  id: "prompts.width",
  default: 100,
  min: 40,
  max: 240,
  description: "Width of the prompts manager, in cells; it never exceeds the window.",
  ui: { ...UI, label: "Manager width" },
});
const previewLines = intSetting({
  id: "prompts.previewLines",
  default: 4,
  min: 1,
  max: 50,
  description:
    "Lines of a prompt's text the manager's preview shows before it cuts with an ellipsis.",
  ui: { ...UI, label: "Preview lines" },
});

const PROMPTS_TABLE = textTable("prompts", UI, {
  projectDirectory: [
    ".sypi/prompts",
    "Project folder",
    "Folder of the project's prompts, relative to the workspace; empty reads none.",
  ],
  title: ["Prompts", "Title", "Heading of the prompt manager."],
  placeholder: ["Search prompts", "Search hint", "Hint in the prompt manager's search field."],
  globalSource: ["global", "Global source name", "Names prompts from your own folder."],
  projectSource: ["project", "Project source name", "Names prompts from the project folder."],
  newCommand: ["new", "New subcommand", "`/prompts new <name>` starts a prompt in the editor."],
  editCommand: ["edit", "Edit subcommand", "`/prompts edit <name>` opens a prompt in the editor."],
  starter: [
    "$ARGUMENTS",
    "New prompt text",
    "Text a new prompt starts with; $ARGUMENTS and $1, $2... take what follows the command.",
  ],
  openCommand: [
    "",
    "Open command",
    "Program that opens a prompt file from the manager; empty uses the system opener (open or xdg-open).",
  ],
  notFound: ["No prompt named {name}", "Not found", "{name} is the name asked for."],
  invalidName: [
    "A name is letters, digits, dot, dash or underscore, starting with a letter or digit",
    "Invalid name",
    "Shown when a prompt name cannot be a file name.",
  ],
  exists: [
    "A prompt named {name} already exists here",
    "Name taken",
    "{name} is the name asked for.",
  ],
  readOnly: [
    "Read-only: kept in {folder}",
    "Read-only notice",
    "Shown when a prompt read from another setup's folder is asked to be deleted; {folder} is that folder.",
  ],
  foreignTag: [
    "from {folder}",
    "Other-folder tag",
    "Tag of a prompt read from another setup's folder, which SyPi never writes to; {folder} is that folder.",
  ],
  empty: [
    "No saved prompts yet. New writes the first one.",
    "No prompts",
    "Shown when no folder holds a prompt.",
  ],
  noMatch: ["No prompt matches", "No match", "Shown when the search matches nothing."],
  newLabel: ["New", "New button", "Button that starts a prompt."],
  editLabel: ["Edit", "Edit button", "Button that edits the chosen prompt."],
  duplicateLabel: ["Duplicate", "Duplicate button", "Button that copies the chosen prompt."],
  deleteLabel: ["Delete", "Delete button", "Button that deletes the chosen prompt."],
  useLabel: ["Use", "Use button", "Button that puts the chosen prompt in the composer."],
  openLabel: ["Open file", "Open file button", "Button that opens the prompt's file."],
  saveLabel: ["Save", "Save button", "Button that saves the prompt being edited."],
  cancelLabel: ["Cancel", "Cancel button", "Button that leaves the editor or a confirmation."],
  confirmDelete: ["Delete /{name}?", "Delete question", "{name} is the prompt to delete."],
  confirmYes: ["Delete", "Confirm delete button", "Button that confirms a deletion."],
  nameLabel: ["Name", "Name field", "Label of the name field."],
  descriptionLabel: ["About", "Description field", "Label of the description field."],
  hintLabel: ["Args", "Arguments field", "Label of the arguments hint field."],
  bodyLabel: ["Prompt text", "Text field", "Accessible name of the prompt text field."],
  scopeLabel: ["Where", "Scope choice", "Accessible name of the global or project choice."],
  copySuffix: ["-copy", "Copy suffix", "Added to a duplicate's name."],
  hints: [
    "enter use  alt+n new  alt+e edit  alt+d duplicate  alt+x delete  esc close",
    "Key hints",
    "Footnote of the manager; empty hides it.",
  ],
});
const PROMPTS_TEXT = {
  ...PROMPTS_TABLE,
  projectDirectory: sensitive(PROMPTS_TABLE.projectDirectory),
  openCommand: sensitive(PROMPTS_TABLE.openCommand),
};

export const PROMPTS_SETTINGS = [
  promptsEnabled,
  promptsDirectory,
  promptsExtraDirectories,
  foreignDirs,
  width,
  previewLines,
  ...Object.values(PROMPTS_TEXT),
] as const;

export type PromptsConfig = TextValues<typeof PROMPTS_TEXT> & {
  readonly enabled: boolean;
  /** Resolved: never empty. */
  readonly directory: string;
  readonly extraDirectories: readonly string[];
  /** The other-setup prompt folders switched on (relative names, as in `FOREIGN_FOLDERS`). */
  readonly foreignDirs: readonly string[];
  readonly width: number;
  readonly previewLines: number;
};

export function promptsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
  home: string,
): PromptsConfig {
  const directory = get(promptsDirectory);
  return {
    ...textValues(PROMPTS_TEXT, get),
    enabled: get(promptsEnabled),
    directory: directory === "" ? join(home, "prompts") : directory,
    extraDirectories: get(promptsExtraDirectories),
    foreignDirs: chosenFolders(get(foreignDirs) satisfies FolderSwitches, FOREIGN_FOLDERS),
    width: get(width),
    previewLines: get(previewLines),
  };
}
