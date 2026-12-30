const KINDS = [
  "prisma",
  "drizzle",
  "knex",
  "typeorm",
  "sequelize",
  "alembic",
  "django",
  "rails",
  "diesel",
  "sqlx",
  "flyway",
  "goose",
  "golang-migrate",
] as const;
export type KindId = (typeof KINDS)[number];
const GUARDS = ["refuse", "off"] as const;
const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];

/** Package settings (Settings > Plugins tab > Package settings > Database migrations settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** The migration tool to use; auto picks the first one the project's files show. */
  readonly tool: "auto" | KindId;
  /** The migrations folder, relative to the workspace; empty uses the tool's own. */
  readonly directory: string;
  /** Folders searched for programs before the usual ones. */
  readonly path: readonly string[];
  /** refuse: apply and roll back are refused on a production-looking database unless confirmed. */
  readonly guard: (typeof GUARDS)[number];
  /** The variable the tools read the database address from; looked up in `envFiles`. */
  readonly urlVariable: string;
  /** Workspace files read for the variable, first one that has it wins. */
  readonly envFiles: readonly string[];
  /** Regular expressions (case-insensitive) on the address that make it production. */
  readonly productionPatterns: readonly string[];
  /** Whether a database on a host other than this machine counts as production. */
  readonly remoteIsProduction: boolean;
  /** Seconds the status command may run. */
  readonly timeoutSeconds: number;
  /** Seconds a finished scan is reused; a migration run, Rescan or a changed setting scan again at once. */
  readonly cacheSeconds: number;
  /** Seconds a migrations.apply call waits before it leaves the command running in the background. */
  readonly waitSeconds: number;
  /** Seconds a migration command may run before it is stopped. */
  readonly runTimeoutSeconds: number;
  /** Bytes of each of stdout and stderr kept; the end is kept. */
  readonly outputBytes: number;
  /** Whether a migration run is listed in the host's Jobs tray with its output. */
  readonly hostJobs: boolean;
  /** Migrations drawn per page of the panel. */
  readonly rowsShown: number;
  /** Rows `migrations.status` returns at most. */
  readonly toolRows: number;
  /** Bytes of a migration's text the panel shows. */
  readonly previewBytes: number;
  readonly applyLabel: string;
  readonly rollbackLabel: string;
  readonly createLabel: string;
  readonly appliedTone: Tone;
  readonly pendingTone: Tone;
  readonly failedTone: Tone;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  tool: "auto",
  directory: "",
  path: [],
  guard: "refuse",
  urlVariable: "DATABASE_URL",
  envFiles: [".env.local", ".env"],
  productionPatterns: [
    "(?<!(?:^|[^a-z])non[-_]?)prod(uction)?|^live|(^|[^a-z])(prd|live)([^a-z]|$)",
  ],
  remoteIsProduction: true,
  timeoutSeconds: 60,
  cacheSeconds: 30,
  waitSeconds: 60,
  runTimeoutSeconds: 600,
  outputBytes: 12000,
  hostJobs: true,
  rowsShown: 10,
  toolRows: 100,
  previewBytes: 6000,
  applyLabel: "Apply pending",
  rollbackLabel: "Roll back one",
  createLabel: "Create migration",
  appliedTone: "success",
  pendingTone: "warning",
  failedTone: "danger",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  timeoutSeconds: [5, 600],
  cacheSeconds: [0, 3600],
  waitSeconds: [1, 300],
  runTimeoutSeconds: [10, 3600],
  outputBytes: [1000, 24000],
  rowsShown: [1, 12],
  toolRows: [1, 200],
  previewBytes: [200, 12000],
};
const FLAGS = ["enabled", "hostJobs", "remoteIsProduction"] as const;
const LABELS = { applyLabel: 32, rollbackLabel: 32, createLabel: 32 } as const;
const CHOICES = {
  tool: ["auto", ...KINDS],
  guard: GUARDS,
  appliedTone: TONES,
  pendingTone: TONES,
  failedTone: TONES,
} as const;
const LISTS = ["path", "envFiles", "productionPatterns"] as const;

const fail = (why: string) => new Error(`Invalid db-migrations configuration: ${why}`);
const choose = <T extends string>(allowed: readonly T[], key: string, given: unknown): T => {
  const chosen = allowed.find((name) => name === given);
  if (chosen === undefined) throw fail(`${key} must be one of ${allowed.join(", ")}`);
  return chosen;
};

function words(value: unknown, key: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 32 ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > 128)
  )
    throw fail(`${key} must be a list of up to 32 short strings`);
  return value as string[];
}

const compiles = (pattern: string) => {
  try {
    return new RegExp(pattern, "iu") instanceof RegExp;
  } catch {
    return false;
  }
};

/** A workspace-relative folder: no leading slash, no `..` step. */
const relative = (value: string) => !value.startsWith("/") && !value.split(/[\\/]/u).includes("..");

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(LABELS),
    ...Object.keys(CHOICES),
    ...FLAGS,
    ...LISTS,
    "directory",
    "urlVariable",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const [key, max] of Object.entries(LABELS) as [keyof typeof LABELS, number][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given === "" || given.length > max)
      throw fail(`${key} must be text of 1 to ${max} characters`);
    out[key] = given;
  }
  if (input["tool"] !== undefined) out.tool = choose(CHOICES.tool, "tool", input["tool"]);
  if (input["guard"] !== undefined) out.guard = choose(CHOICES.guard, "guard", input["guard"]);
  for (const key of ["appliedTone", "pendingTone", "failedTone"] as const)
    if (input[key] !== undefined) out[key] = choose(TONES, key, input[key]);
  for (const key of LISTS) if (input[key] !== undefined) out[key] = words(input[key], key);
  if (!out.productionPatterns.every(compiles))
    throw fail("productionPatterns entries must be valid regular expressions");
  if (out.path.some((entry) => !entry.startsWith("/") && !/^[A-Za-z]:[\\/]/u.test(entry)))
    throw fail("path entries must be absolute folders");
  if (out.envFiles.some((entry) => !relative(entry)))
    throw fail("envFiles entries must be workspace-relative files");
  const directory = input["directory"];
  if (directory !== undefined) {
    if (typeof directory !== "string" || directory.length > 200 || !relative(directory))
      throw fail("directory must be a workspace-relative folder");
    out.directory = directory.replace(/\/+$/u, "");
  }
  const variable = input["urlVariable"];
  if (variable !== undefined) {
    if (typeof variable !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(variable))
      throw fail("urlVariable must be an environment variable name");
    out.urlVariable = variable;
  }
  return out;
}
