import { isRecord } from "../files.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  sensitive,
  textSetting,
  withEditor,
  type SettingDefinition,
} from "../registry.ts";

/** How the model states an edit: the whole file, a unified diff, line-anchored edits, search/replace blocks, or a patch set over several files. */
export const EDIT_FORMATS = ["whole", "patch", "hashline", "replace", "patchset"] as const;
export const GENERATED_KINDS = ["none", "lockfiles", "headers", "both"] as const;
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

export const editsFormats = withEditor(
  textSetting({
    id: "edits.formats",
    default: EDIT_FORMATS.join(","),
    pattern: new RegExp(`^(?:${EDIT_FORMATS.join("|")})(?:,(?:${EDIT_FORMATS.join("|")}))*$`, "u"),
    expect: `a comma-separated list of ${EDIT_FORMATS.join(", ")}`,
    description:
      "Edit formats the agent may be given, comma-separated. A profile or model choice outside this list falls back to whole when it is listed, otherwise to the first one listed. Applies from the next run.",
    ui: ui("Enabled formats"),
  }),
  { kind: "ordered", options: EDIT_FORMATS },
);

export const editsFuzzy = sensitive(
  boolSetting({
    id: "edits.fuzzy",
    default: true,
    description:
      "When a patch, patchset or replace edit finds no exact match, accept a single place whose lines match ignoring whitespace (see the threshold). Several such places still refuse the edit. Applies from the next run.",
    ui: ui("Fuzzy matching"),
  }),
);
export const editsFuzzyThreshold = sensitive(
  intSetting({
    id: "edits.fuzzyThreshold",
    default: 95,
    min: 50,
    max: 100,
    description:
      "Percent of an edit's lines that must match, ignoring whitespace, for fuzzy matching to accept a place. At the default every line must match in blocks up to 19 lines; longer blocks may differ by a few lines.",
    ui: ui("Fuzzy threshold (%)"),
  }),
);
export const editsRequireRead = sensitive(
  boolSetting({
    id: "edits.requireRead",
    default: true,
    description:
      "Refuse a patch, patchset, hashline or replace edit of lines the agent has not read this session, or that changed since it read them. Whole-file edits and writes are not checked. Applies from the next run.",
    ui: ui("Require read before edit"),
  }),
);
export const editsGeneratedNudge = sensitive(
  choiceSetting({
    id: "edits.generatedNudge",
    default: "both",
    options: GENERATED_KINDS,
    description:
      "Generated files the agent is warned about when it edits or writes them: none, lockfiles (package-lock.json, Cargo.lock and the like), headers (a header such as @generated or DO NOT EDIT in the first lines) or both. The edit still asks for approval and the agent is told to change the source or generator instead. A kind blocked by edits.generatedBlock is refused instead. Applies from the next run.",
    ui: ui("Warn on generated files"),
  }),
);
export const editsGeneratedBlock = sensitive(
  choiceSetting({
    id: "edits.generatedBlock",
    default: "none",
    options: GENERATED_KINDS,
    description:
      "Generated files whose edits and writes are refused outright: none, lockfiles, headers or both (see edits.generatedNudge for what each means). Applies from the next run.",
    ui: ui("Block generated files"),
  }),
);

export const EDITS_SETTINGS = [
  editsProfileFormats,
  editsModelFormats,
  editsFormats,
  editsReadLineNumbers,
  editsFuzzy,
  editsFuzzyThreshold,
  editsRequireRead,
  editsGeneratedNudge,
  editsGeneratedBlock,
] as const;

export interface EditsConfig {
  readonly profileFormats: FormatTable;
  readonly modelFormats: FormatTable;
  readonly readLineNumbers: boolean;
  readonly enabled: readonly EditFormat[];
  /** Share (0 to 1) of lines a fuzzy match needs; null when fuzzy matching is off. */
  readonly fuzzy: number | null;
  /** The threshold share, kept even while fuzzy matching is off so a change shows in the live config. */
  readonly fuzzyThreshold: number;
  readonly requireRead: boolean;
  readonly generatedNudge: (typeof GENERATED_KINDS)[number];
  readonly generatedBlock: (typeof GENERATED_KINDS)[number];
}

export function editsConfig(get: <T>(definition: SettingDefinition<T>) => T): EditsConfig {
  return {
    profileFormats: get(editsProfileFormats),
    modelFormats: get(editsModelFormats),
    readLineNumbers: get(editsReadLineNumbers),
    enabled: [...new Set(get(editsFormats).split(","))] as EditFormat[],
    fuzzy: get(editsFuzzy) ? get(editsFuzzyThreshold) / 100 : null,
    fuzzyThreshold: get(editsFuzzyThreshold) / 100,
    requireRead: get(editsRequireRead),
    generatedNudge: get(editsGeneratedNudge),
    generatedBlock: get(editsGeneratedBlock),
  };
}
