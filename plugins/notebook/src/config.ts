/** Package settings (Settings > Plugins tab > Package settings > Notebooks settings); every field is optional. */
export interface Configuration {
  /** Largest .ipynb read or written, in bytes. */
  readonly maxFileBytes: number;
  /** Cells one read returns at most. */
  readonly maxCells: number;
  /** Characters kept of one cell's source and of one output. */
  readonly maxSourceChars: number;
  readonly maxOutputChars: number;
  /** Whether a read lists outputs (and saves their pictures) at all. */
  readonly includeOutputs: boolean;
  /** Pictures saved per read, and the largest one. */
  readonly maxImages: number;
  readonly maxImageBytes: number;
  /** Workspace-relative folder that receives the pictures of outputs. */
  readonly outputDirectory: string;
  /** Whether replacing a code cell clears its outputs and run count (they no longer match). */
  readonly clearOutputsOnEdit: boolean;
}

export const DEFAULTS: Configuration = {
  maxFileBytes: 20 * 1024 * 1024,
  maxCells: 50,
  maxSourceChars: 4000,
  maxOutputChars: 1500,
  includeOutputs: true,
  maxImages: 8,
  maxImageBytes: 8 * 1024 * 1024,
  outputDirectory: ".sypi/notebook",
  clearOutputsOnEdit: true,
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  maxFileBytes: [1024, 200 * 1024 * 1024],
  maxCells: [1, 500],
  maxSourceChars: [100, 40000],
  maxOutputChars: [0, 20000],
  maxImages: [0, 32],
  maxImageBytes: [1024, 64 * 1024 * 1024],
};
const FLAGS = ["includeOutputs", "clearOutputsOnEdit"] as const;

const fail = (why: string) => new Error(`Invalid notebook configuration: ${why}`);

/** A folder under the workspace: relative, no `..`, no dot-only or empty parts. */
export function validFolder(value: string): boolean {
  if (value === "" || value.length > 256 || value.includes("\0") || value.startsWith("/"))
    return false;
  return value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [...Object.keys(RANGES), ...FLAGS, "outputDirectory"];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const result = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    result[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    result[key] = given;
  }
  const directory = input["outputDirectory"] ?? DEFAULTS.outputDirectory;
  if (typeof directory !== "string" || !validFolder(directory))
    throw fail("outputDirectory must be a folder inside the workspace");
  result["outputDirectory"] = directory;
  return result;
}
