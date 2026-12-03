/** Package settings (Settings > Plugins tab > Package settings > Test runner settings); every field is optional. */
export const FRAMEWORKS = ["vitest", "jest", "node", "pytest", "cargo", "go"] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export interface Settings {
  /** `auto` picks from the project's files; a name forces that framework. */
  readonly framework: "auto" | Framework;
  /**
   * The command that starts a framework, replacing the built-in one: `{"vitest": ["pnpm", "exec",
   * "vitest", "run"]}`. The package adds its own reporter flags and the file or name filter after it.
   */
  readonly commands: Readonly<Partial<Record<Framework, readonly string[]>>>;
  /** Prefer a runner installed in the project (`node_modules/.bin`) over the one on PATH. */
  readonly preferLocal: boolean;
  /** A run that is still going after this is killed. */
  readonly timeoutSeconds: number;
  /** Bytes of a run's output kept for parsing; the rest is dropped and the run says so. */
  readonly maxOutputBytes: number;
  /** Characters of failure detail the model is shown. */
  readonly reportChars: number;
  /** Failures described in full (message, location, expected/actual) in a result. */
  readonly maxFailures: number;
  /** List passing tests too, not only the failed and skipped ones and a count per file. */
  readonly showPassed: boolean;
  /** Names of environment variables the tests may inherit; they otherwise get a small fixed environment. */
  readonly passEnv: readonly string[];
  /** Seconds between progress updates of the panel during a run. */
  readonly progressSeconds: number;
  /** Tell the model about a run the user started (`/tests`, the panel buttons) on its next request. */
  readonly tellModel: boolean;
  /** Failed tests drawn in the panel. */
  readonly panelFailures: number;
  /** Earlier runs listed in the panel. */
  readonly panelHistory: number;
  /** Lines of each failure drawn in the panel. */
  readonly panelDetailLines: number;
}

export const DEFAULTS: Settings = {
  framework: "auto",
  commands: {},
  preferLocal: true,
  timeoutSeconds: 300,
  maxOutputBytes: 4 * 1024 * 1024,
  reportChars: 2000,
  maxFailures: 10,
  showPassed: false,
  passEnv: [],
  progressSeconds: 1,
  tellModel: true,
  panelFailures: 8,
  panelHistory: 5,
  panelDetailLines: 8,
};

const RANGES = {
  timeoutSeconds: [1, 900],
  maxOutputBytes: [64 * 1024, 32 * 1024 * 1024],
  reportChars: [200, 6000],
  maxFailures: [1, 50],
  progressSeconds: [1, 30],
  panelFailures: [1, 30],
  panelHistory: [0, 20],
  panelDetailLines: [1, 40],
} as const;
const FLAGS = ["preferLocal", "showPassed", "tellModel"] as const;

const bad = (why: string): never => {
  throw new Error(`Invalid test-runner settings: ${why}`);
};

function commandsOf(value: unknown): Settings["commands"] {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return bad("commands must be an object of framework to command");
  const out: Partial<Record<Framework, readonly string[]>> = {};
  for (const [name, argv] of Object.entries(value)) {
    if (!FRAMEWORKS.includes(name as Framework))
      bad(`commands names an unknown framework "${name}" (${FRAMEWORKS.join(", ")})`);
    if (
      !Array.isArray(argv) ||
      argv.length === 0 ||
      argv.length > 32 ||
      argv.some((part) => typeof part !== "string" || part.length > 512 || part.includes("\0")) ||
      argv[0] === ""
    )
      bad(`commands "${name}" must be a command: a list of 1-32 strings, the first non-empty`);
    out[name as Framework] = argv as string[];
  }
  return out;
}

/** `null` or absent means all defaults; anything unknown or out of range is refused, never guessed. */
export function settings(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!(key in DEFAULTS)) bad(`unknown setting "${key}"`);
  const flag = (key: (typeof FLAGS)[number]): boolean => {
    const given = input[key];
    if (given === undefined) return DEFAULTS[key];
    return typeof given === "boolean" ? given : bad(`${key} must be true or false`);
  };
  const whole = (key: keyof typeof RANGES): number => {
    const given = input[key];
    if (given === undefined) return DEFAULTS[key];
    const [min, max] = RANGES[key];
    return typeof given === "number" && Number.isSafeInteger(given) && given >= min && given <= max
      ? given
      : bad(`${key} must be a whole number from ${min} to ${max}`);
  };
  const framework = input["framework"] ?? DEFAULTS.framework;
  if (framework !== "auto" && !FRAMEWORKS.includes(framework as Framework))
    bad(`framework must be auto or one of ${FRAMEWORKS.join(", ")}`);
  const passEnv = input["passEnv"] ?? DEFAULTS.passEnv;
  if (
    !Array.isArray(passEnv) ||
    passEnv.length > 50 ||
    passEnv.some(
      (name) => typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(name),
    )
  )
    bad("passEnv must be a list of up to 50 environment variable names");
  return {
    framework: framework as Settings["framework"],
    commands: input["commands"] === undefined ? DEFAULTS.commands : commandsOf(input["commands"]),
    preferLocal: flag("preferLocal"),
    timeoutSeconds: whole("timeoutSeconds"),
    maxOutputBytes: whole("maxOutputBytes"),
    reportChars: whole("reportChars"),
    maxFailures: whole("maxFailures"),
    showPassed: flag("showPassed"),
    passEnv: passEnv as string[],
    progressSeconds: whole("progressSeconds"),
    tellModel: flag("tellModel"),
    panelFailures: whole("panelFailures"),
    panelHistory: whole("panelHistory"),
    panelDetailLines: whole("panelDetailLines"),
  };
}
