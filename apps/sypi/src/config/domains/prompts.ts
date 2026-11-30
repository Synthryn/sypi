import { join } from "node:path";
import { boolSetting, textSetting, type SettingDefinition, sensitive } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Prompt templates" } as const;

export const promptsEnabled = boolSetting({
  id: "prompts.enabled",
  default: true,
  description: "The prompt templates plugin: /prompts and its palette entry. Off removes both.",
  ui: { ...UI, label: "Enabled" },
});
export const promptsDirectory = textSetting({
  id: "prompts.directory",
  default: "",
  empty: true,
  description: "Folder of your own prompt templates (*.md); empty means prompts/ in the SyPi home.",
  ui: { ...UI, label: "Folder" },
});

const PROMPTS_TABLE = textTable("prompts", UI, {
  projectDirectory: [
    ".sypi/prompts",
    "Project folder",
    "Folder of the project's templates, relative to the workspace; empty reads none.",
  ],
  title: ["Prompts", "Title", "Heading of the prompt list."],
  placeholder: ["Search prompts", "Search hint", "Hint in the prompt list's search field."],
  globalSource: ["global", "Global source name", "Names templates from your own folder."],
  projectSource: ["project", "Project source name", "Names templates from the project folder."],
  newCommand: ["new", "New subcommand", "`/prompts new <name>` creates a template and opens it."],
  editCommand: ["edit", "Edit subcommand", "`/prompts edit <name>` opens a template's file."],
  starter: [
    "---\ndescription: \n---\n$ARGUMENTS\n",
    "New template text",
    "Text a new template starts with.",
  ],
  openCommand: [
    "",
    "Open command",
    "Program that opens a template file; empty uses the system opener (open or xdg-open).",
  ],
  notFound: ["No prompt template named {name}", "Not found", "{name} is the name asked for."],
  empty: [
    "No prompt templates yet: /prompts new <name> creates one",
    "No templates",
    "Shown when no folder holds a template.",
  ],
});
const PROMPTS_TEXT = {
  ...PROMPTS_TABLE,
  openCommand: sensitive(PROMPTS_TABLE.openCommand),
};

export const PROMPTS_SETTINGS = [
  promptsEnabled,
  promptsDirectory,
  ...Object.values(PROMPTS_TEXT),
] as const;

export type PromptsConfig = TextValues<typeof PROMPTS_TEXT> & {
  readonly enabled: boolean;
  /** Resolved: never empty. */
  readonly directory: string;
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
  };
}
