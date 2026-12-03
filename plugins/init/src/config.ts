/** Package settings (Settings > Plugins tab > Package settings > Project init settings); every field is optional. */
export const SECTIONS = ["overview", "commands", "layout", "conventions", "verification"] as const;
export type Section = (typeof SECTIONS)[number];

export interface Configuration {
  /** The instructions file, a plain file name in the workspace root. */
  readonly fileName: string;
  /** Sections drafted, in this order. */
  readonly sections: readonly Section[];
  /** Whether the child role refines the scanned draft (false drafts from the scan alone). */
  readonly useModel: boolean;
  /** The child role (bound to the profile model) that refines the draft. */
  readonly role: string;
  /** Largest draft, in bytes. */
  readonly maxBytes: number;
  /** Folder levels listed in the layout section. */
  readonly layoutDepth: number;
  /** Folders listed in the layout section. */
  readonly layoutEntries: number;
  /** Existing files whose presence and first lines inform the draft. */
  readonly contextFiles: readonly string[];
  /** Folder names never listed or counted. */
  readonly ignore: readonly string[];
}

export const DEFAULTS: Configuration = {
  fileName: "AGENTS.md",
  sections: SECTIONS,
  useModel: true,
  role: "analyst",
  maxBytes: 8000,
  layoutDepth: 2,
  layoutEntries: 30,
  contextFiles: ["AGENTS.md", "README.md", "CONTRIBUTING.md", "DEVELOPMENT.md"],
  ignore: [".git", "node_modules", "dist", "build", "coverage", "target", ".cache", ".sypi"],
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  maxBytes: [2000, 16000],
  layoutDepth: [1, 3],
  layoutEntries: [5, 100],
};

const fail = (why: string) => new Error(`Invalid init configuration: ${why}`);
const names = (value: unknown, key: string, max: number): string[] => {
  if (!Array.isArray(value) || value.length > max || value.some((item) => !isPlain(item)))
    throw fail(`${key} must be a list of up to ${max} plain names`);
  return value as string[];
};
/** A plain file or folder name: no separators, not `.` or `..`, no control characters. */
const isPlain = (name: unknown): name is string =>
  typeof name === "string" &&
  name.length >= 1 &&
  name.length <= 128 &&
  name !== "." &&
  name !== ".." &&
  Array.from({ length: name.length }, (_, at) => name.charCodeAt(at)).every(
    (code) => code >= 32 && code !== 47 && code !== 92,
  );

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    "fileName",
    "sections",
    "useModel",
    "role",
    "contextFiles",
    "ignore",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const result = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key] ?? DEFAULTS[key];
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    result[key] = given;
  }
  const fileName = input["fileName"] ?? DEFAULTS.fileName;
  if (!isPlain(fileName))
    throw fail("fileName must be a file name in the workspace root, without a path");
  const sections = input["sections"] ?? DEFAULTS.sections;
  if (
    !Array.isArray(sections) ||
    sections.length === 0 ||
    new Set(sections).size !== sections.length ||
    sections.some((s) => !SECTIONS.includes(s as Section))
  )
    throw fail(`sections must be a non-empty list of distinct names from ${SECTIONS.join(", ")}`);
  const useModel = input["useModel"] ?? DEFAULTS.useModel;
  if (typeof useModel !== "boolean") throw fail("useModel must be true or false");
  const role = input["role"] ?? DEFAULTS.role;
  if (typeof role !== "string" || !/^[\w.-]{1,64}$/u.test(role))
    throw fail("role must be a child role id");
  return {
    ...result,
    fileName,
    sections,
    useModel,
    role,
    contextFiles: names(input["contextFiles"] ?? DEFAULTS.contextFiles, "contextFiles", 20),
    ignore: names(input["ignore"] ?? DEFAULTS.ignore, "ignore", 100),
  };
}
