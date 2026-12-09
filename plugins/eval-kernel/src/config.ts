/** Package settings (Settings > Plugins tab > Package settings > Code kernels settings); every field is optional. */
export interface Configuration {
  /** Interpreter overrides; a bare name is looked up on the search path. */
  readonly python: string | undefined;
  readonly node: string | undefined;
  /** Default and ceiling for one cell, in seconds. */
  readonly timeoutSeconds: number;
  readonly maxTimeoutSeconds: number;
  /** Bytes kept of stdout and of stderr, each. */
  readonly maxOutputBytes: number;
  readonly maxRows: number;
  readonly maxColumns: number;
  readonly maxCellChars: number;
  /** Workspace-relative folder that receives PNG results. */
  readonly outputDirectory: string;
  readonly maxImageBytes: number;
  readonly maxImages: number;
  /** A kernel nobody used for this long is stopped; 0 keeps kernels until they are reset. */
  readonly idleMinutes: number;
  /** Cells may call tools, subagents and models (off: a cell is plain code). Each bridge below also needs this. */
  readonly bridges: boolean;
  readonly bridgeTools: boolean;
  readonly bridgeAgents: boolean;
  readonly bridgeJudge: boolean;
  readonly bridgeCompletion: boolean;
  /** Bridge calls one cell may make, and how many run at once. */
  readonly bridgeMaxCalls: number;
  readonly bridgeConcurrency: number;
}

export const DEFAULTS: Configuration = {
  python: undefined,
  node: undefined,
  timeoutSeconds: 30,
  maxTimeoutSeconds: 300,
  maxOutputBytes: 16000,
  maxRows: 50,
  maxColumns: 20,
  maxCellChars: 200,
  outputDirectory: ".sypi/eval",
  maxImageBytes: 8 * 1024 * 1024,
  maxImages: 8,
  idleMinutes: 30,
  bridges: false,
  bridgeTools: true,
  bridgeAgents: true,
  bridgeJudge: true,
  bridgeCompletion: true,
  bridgeMaxCalls: 20,
  bridgeConcurrency: 3,
};

const FLAGS = [
  "bridges",
  "bridgeTools",
  "bridgeAgents",
  "bridgeJudge",
  "bridgeCompletion",
] as const;

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  timeoutSeconds: [1, 600],
  maxTimeoutSeconds: [1, 600],
  maxOutputBytes: [1000, 20000],
  maxRows: [1, 500],
  maxColumns: [1, 64],
  maxCellChars: [10, 400],
  maxImageBytes: [1024, 64 * 1024 * 1024],
  maxImages: [1, 16],
  idleMinutes: [0, 1440],
  bridgeMaxCalls: [1, 200],
  bridgeConcurrency: [1, 8],
};

const fail = (why: string) => new Error(`Invalid eval-kernel configuration: ${why}`);

const executable = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value === "" || value.length > 1024 || value.includes("\0"))
    throw fail(`${name} must be a path or command name`);
  return value;
};

/** A folder under the workspace: relative, no `..`, no dot-only or empty parts. */
export function validFolder(value: string): boolean {
  if (value === "" || value.length > 256 || value.includes("\0") || value.startsWith("/"))
    return false;
  const parts = value.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..");
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  // The passthrough lists are read by the host when the plugin starts (see launch.ts).
  const known = [
    ...Object.keys(RANGES),
    ...FLAGS,
    "python",
    "node",
    "outputDirectory",
    "envPassthroughNames",
    "envPassthroughPrefixes",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  for (const key of ["envPassthroughNames", "envPassthroughPrefixes"])
    if (input[key] !== undefined && typeof input[key] !== "string")
      throw fail(`${key} must be comma-separated names`);
  const directory = input["outputDirectory"] ?? DEFAULTS.outputDirectory;
  if (typeof directory !== "string" || !validFolder(directory))
    throw fail("outputDirectory must be a folder inside the workspace");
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
  // An emptied settings field means the default interpreter again.
  const interpreter = (name: "python" | "node") =>
    input[name] === undefined || input[name] === "" ? undefined : executable(input[name], name);
  result.python = interpreter("python");
  result.node = interpreter("node");
  result.outputDirectory = directory;
  if (result.timeoutSeconds > result.maxTimeoutSeconds)
    throw fail("timeoutSeconds is above maxTimeoutSeconds");
  return result;
}
