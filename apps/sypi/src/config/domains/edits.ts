import { isRecord } from "../files.ts";
import { boolSetting, objectSetting, type SettingDefinition } from "../registry.ts";

/** How the model states an edit: the whole file, a unified diff, line-anchored edits, or search/replace blocks. */
export const EDIT_FORMATS = ["whole", "patch", "hashline", "replace"] as const;
export type EditFormat = (typeof EDIT_FORMATS)[number];

type FormatTable = Readonly<Record<string, EditFormat>>;

/** A table of name to format; the name is a profile id or a model-id fragment. */
function parseTable(value: unknown): { value: FormatTable } | { error: string } {
  if (!isRecord(value)) return { error: "must be a table of name to edit format" };
  const table: Record<string, EditFormat> = {};
  for (const [name, format] of Object.entries(value)) {
    if (name === "" || name.length > 256) return { error: "names must be 1 to 256 characters" };
    if (typeof format !== "string" || !(EDIT_FORMATS as readonly string[]).includes(format)) {
      return { error: `${name}: must be one of ${EDIT_FORMATS.map((f) => `"${f}"`).join(", ")}` };
    }
    table[name] = format as EditFormat;
  }
  return { value: table };
}

const ui = (label: string) => ({ tab: "Agents", group: "Edit formats", label });

export const editsProfileFormats = objectSetting<FormatTable>({
  id: "edits.profileFormats",
  default: {},
  description:
    "Edit format a profile's models use, by profile id: whole, patch, hashline or replace. A model entry below wins over this.",
  ui: ui("Per profile"),
  parse: parseTable,
});
export const editsModelFormats = objectSetting<FormatTable>({
  id: "edits.modelFormats",
  default: {},
  description:
    'Edit format by model id fragment (case-insensitive, the longest match wins), e.g. gpt = "patch". Models not listed here or on the profile use the built-in table.',
  ui: ui("Per model"),
  parse: parseTable,
});

export const editsReadLineNumbers = boolSetting({
  id: "edits.readLineNumbers",
  default: false,
  description:
    "Number the lines of every file the agent reads under the whole, patch and replace formats (hashline always shows anchored line numbers). The numbers are display only: the agent is told to leave them out of what it writes. Applies from the next run.",
  ui: ui("Reading"),
});

export const EDITS_SETTINGS = [
  editsProfileFormats,
  editsModelFormats,
  editsReadLineNumbers,
] as const;

export interface EditsConfig {
  readonly profileFormats: FormatTable;
  readonly modelFormats: FormatTable;
  readonly readLineNumbers: boolean;
}

export function editsConfig(get: <T>(definition: SettingDefinition<T>) => T): EditsConfig {
  return {
    profileFormats: get(editsProfileFormats),
    modelFormats: get(editsModelFormats),
    readLineNumbers: get(editsReadLineNumbers),
  };
}
