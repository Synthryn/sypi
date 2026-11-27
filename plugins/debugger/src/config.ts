/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Interpreter overrides; a bare name is looked up on the search path. */
  readonly node: string | undefined;
  readonly python: string | undefined;
  /** How long a launch, continue or step waits for the program to stop or end, in seconds. */
  readonly timeoutSeconds: number;
  readonly maxTimeoutSeconds: number;
  /** Bytes of the program's output returned by one call. */
  readonly maxOutputBytes: number;
  /** Rows of a stack, variable or breakpoint table. */
  readonly maxRows: number;
  /** Children shown when a variable is expanded below the first level. */
  readonly maxChildren: number;
  /** Lines of source shown around the line a program stopped on. */
  readonly contextLines: number;
  /** Debug only the user's own code (Python). */
  readonly justMyCode: boolean;
  /** Leave Node.js's own frames out of stack tables (they stay reachable by frame id). */
  readonly hideInternalFrames: boolean;
}

export const DEFAULTS: Configuration = {
  node: undefined,
  python: undefined,
  timeoutSeconds: 8,
  maxTimeoutSeconds: 60,
  maxOutputBytes: 4000,
  maxRows: 50,
  maxChildren: 10,
  contextLines: 2,
  justMyCode: true,
  hideInternalFrames: true,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  timeoutSeconds: [1, 60],
  maxTimeoutSeconds: [1, 60],
  maxOutputBytes: [200, 8000],
  maxRows: [1, 80],
  maxChildren: [1, 40],
  contextLines: [0, 10],
};

const fail = (why: string) => new Error(`Invalid debugger configuration: ${why}`);

const executable = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value === "" || value.length > 1024 || value.includes("\0"))
    throw fail(`${name} must be a path or command name`);
  return value;
};

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [...Object.keys(RANGES), "node", "python", "justMyCode", "hideInternalFrames"];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const numbers: Record<string, number> = {};
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) {
      numbers[key] = (DEFAULTS as unknown as Record<string, number>)[key] as number;
      continue;
    }
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    numbers[key] = given;
  }
  const flags: Record<string, boolean> = {};
  for (const key of ["justMyCode", "hideInternalFrames"] as const) {
    const given = input[key] ?? DEFAULTS[key];
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    flags[key] = given;
  }
  const result = {
    ...(numbers as unknown as Configuration),
    node: input["node"] === undefined ? undefined : executable(input["node"], "node"),
    python: input["python"] === undefined ? undefined : executable(input["python"], "python"),
    justMyCode: flags["justMyCode"] as boolean,
    hideInternalFrames: flags["hideInternalFrames"] as boolean,
  };
  if (result.timeoutSeconds > result.maxTimeoutSeconds)
    throw fail("timeoutSeconds is above maxTimeoutSeconds");
  return result;
}
