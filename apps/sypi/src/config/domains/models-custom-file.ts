import type { SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const CUSTOM_FILE_TEXT = textTable(
  "models",
  { tab: "Interface", group: "Models" },
  {
    groupCustomFile: [
      "Your providers file",
      "File group title",
      "Group in the provider list that reports the providers file.",
    ],
    customFileStatus: [
      "Providers file: {count} loaded",
      "File status text",
      "Shows how many providers the file defines; {count}.",
    ],
    customFileProblem: [
      "{problem}",
      "File problem text",
      "One entry (or the file) the runtime refused, the others still loaded; {problem}.",
    ],
    customFileReload: ["Reload the file", "File reload button", "Reads the providers file again."],
    customFileReloadHint: [
      "Read it again after editing",
      "File reload hint",
      "Says when to reload the providers file.",
    ],
    customFileOpen: [
      "Open the file",
      "File open button",
      "Creates the providers file when missing and shows where it is.",
    ],
    customFileOpened: [
      "Ready to edit: {path}",
      "File opened text",
      "Shown after Open; {path} is where to open it in an editor.",
    ],
    customFileFailed: [
      "Providers file: {reason}",
      "File refusal text",
      "Shown when the runtime could not report or reload the file; {reason}.",
    ],
  },
);

export const MODELS_CUSTOM_FILE_SETTINGS = Object.values(CUSTOM_FILE_TEXT);
export type ModelsCustomFileConfig = TextValues<typeof CUSTOM_FILE_TEXT>;
export const modelsCustomFileConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelsCustomFileConfig => textValues(CUSTOM_FILE_TEXT, get);
