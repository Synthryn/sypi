export type Sort = "folder" | "name" | "recent";

/** Package settings: every choice about what the panel shows, says and does. */
export interface Configuration {
  /** Snippets listed in the panel and in a list result. */
  readonly listShown: number;
  /** Lines of a snippet the preview shows. */
  readonly previewLines: number;
  /** How the library is ordered. */
  readonly sort: Sort;
  /** The folder a snippet is saved into when none is named. */
  readonly defaultFolder: string;
  /** `{{date}}`, with the tokens YYYY, YY, MM, DD. */
  readonly dateFormat: string;
  /** `{{time}}`, with the tokens HH, mm, ss. */
  readonly timeFormat: string;
  /** What the insert button says. */
  readonly insertLabel: string;
  /** What the copy button says. */
  readonly copyLabel: string;
  /** What the button that inserts a pointer to a snippet too long to insert says. */
  readonly referenceLabel: string;
  /** What the button that starts a snippet from the selected text says. */
  readonly selectionLabel: string;
  /** What the button that starts a snippet from the clipboard says. */
  readonly clipboardLabel: string;
  /** The pointer: `{name}` is the snippet's name. */
  readonly referenceTemplate: string;
  /** Where Export writes, inside the workspace. */
  readonly exportPath: string;
}

const DEFAULTS: Configuration = {
  listShown: 12,
  previewLines: 14,
  sort: "folder",
  defaultFolder: "",
  dateFormat: "YYYY-MM-DD",
  timeFormat: "HH:mm",
  insertLabel: "Insert",
  copyLabel: "Copy",
  referenceLabel: "Insert reference",
  selectionLabel: "New from selection",
  clipboardLabel: "New from clipboard",
  referenceTemplate: "Apply my snippet “{name}” (read it with snippets.get).",
  exportPath: "snippets-export.md",
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  listShown: [1, 40],
  previewLines: [1, 60],
};
const LABELS = [
  "insertLabel",
  "copyLabel",
  "referenceLabel",
  "referenceTemplate",
  "selectionLabel",
  "clipboardLabel",
] as const;
const KNOWN = [
  ...Object.keys(RANGES),
  ...LABELS,
  "sort",
  "defaultFolder",
  "dateFormat",
  "timeFormat",
  "exportPath",
];
export const SORTS: readonly Sort[] = ["folder", "name", "recent"];
/** A name, and each step of a folder path. */
export const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/u;
export const FOLDER =
  /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}(?:\/[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}){0,2}$/u;

const bad = (what: string): never => {
  throw new Error(`Invalid snippets configuration: ${what}`);
};

/** The settings object, or the defaults while nothing is set. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of ["dateFormat", "timeFormat", ...LABELS]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 120 || /[\r\n]/u.test(given))
      bad(`${key} must be short single-line text`);
    out[key] = given;
  }
  if (input["sort"] !== undefined) {
    if (!SORTS.some((known) => known === input["sort"])) bad("sort is folder, name or recent");
    out["sort"] = input["sort"];
  }
  const folder = input["defaultFolder"];
  if (folder !== undefined) {
    if (typeof folder !== "string" || (folder !== "" && !FOLDER.test(folder)))
      bad("defaultFolder must be a folder name such as work/prompts, or empty");
    out["defaultFolder"] = folder;
  }
  const path = input["exportPath"];
  if (path !== undefined) {
    if (
      typeof path !== "string" ||
      !/^[^/\n].{0,200}\.md$/u.test(path) ||
      path.includes("\0") ||
      path.includes("..")
    )
      bad("exportPath must be a relative .md path inside the workspace");
    out["exportPath"] = path;
  }
  return out as unknown as Configuration;
}
