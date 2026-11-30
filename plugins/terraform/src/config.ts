export const BINARIES = ["auto", "terraform", "tofu"] as const;
export const POLICIES = ["call", "never", "allow"] as const;
export type ProtectedApply = (typeof POLICIES)[number];
export const ACTIONS = ["create", "update", "delete", "replace"] as const;
export type Action = (typeof ACTIONS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the tools, the panel and the status segment work at all. */
  readonly enabled: boolean;
  /** `terraform`, `tofu`, or `auto` (the first of them found); an absolute path also works. */
  readonly binary: string;
  /** Folders searched for the program before PATH and the usual install folders. */
  readonly path: readonly string[];
  /** The directory (relative to the workspace) a call uses when it names none. */
  readonly dir: string;
  /** Regular expression (case-insensitive) a directory relative to the workspace matches to be protected. Empty: none. */
  readonly protectedDirs: string;
  /** Regular expression (case-insensitive) a Terraform workspace name matches to be protected. Empty: none. */
  readonly protectedWorkspaces: string;
  /** `call`: applying in a protected place needs `allowProtected: true`; `never`: refused; `allow`: no guard. */
  readonly protectedApply: ProtectedApply;
  /** Seconds a plan may run. */
  readonly planTimeoutSeconds: number;
  /** Seconds a read-only call (validate, fmt, state) may run. */
  readonly readTimeoutSeconds: number;
  /** Seconds after which a running apply is asked to stop (an interrupt: Terraform finishes what is in flight). */
  readonly applyTimeoutSeconds: number;
  /** Minutes a saved plan stays applicable. */
  readonly planMaxAgeMinutes: number;
  /** Saved plans kept; older ones are deleted when a new one is saved. */
  readonly keepPlans: number;
  /** Seconds a plan, apply or state read waits for another run's state lock. */
  readonly lockTimeoutSeconds: number;
  /** Bytes of command output kept; the end is kept. */
  readonly outputBytes: number;
  /** Rows a result table holds. */
  readonly rows: number;
  /** Resources one page of a plan result lists (`tf.plan.summary` pages through the rest). */
  readonly pageRows: number;
  /** Attributes of one resource shown in a plan's text. */
  readonly attributeLimit: number;
  /** Characters of one attribute value shown. */
  readonly valueChars: number;
  /** Regular expression (case-insensitive) on attribute names whose values are hidden in plan and state text. Empty: none. */
  readonly maskAttributes: string;
  /** Environment variables whose names start with one of these are handed to the program. */
  readonly passEnv: readonly string[];
  /** Whether fmt also shows the diff of each unformatted file. */
  readonly fmtDiff: boolean;
  /** Rows of the change table in the panel. */
  readonly panelRows: number;
  /** Attribute lines of the chosen resource in the panel. */
  readonly panelAttributes: number;
  /** Show the workspace in the status line. */
  readonly statusSegment: boolean;
  /** The status text; `{workspace}` and `{dir}` are replaced. */
  readonly statusFormat: string;
  /** Draw the status segment in the danger colour in a protected place. */
  readonly statusTone: boolean;
  /** The text of a change chip; `{action}` (its label below) and `{count}` are replaced. */
  readonly chipFormat: string;
  /** The names the chips and the table use for each kind of change. */
  readonly actionLabels: Readonly<Record<Action, string>>;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  binary: "auto",
  path: [],
  dir: ".",
  protectedDirs: "(^|/)(prod|production|live)(/|$)",
  protectedWorkspaces: "^(prod|production|live)",
  protectedApply: "call",
  planTimeoutSeconds: 300,
  readTimeoutSeconds: 60,
  applyTimeoutSeconds: 1800,
  planMaxAgeMinutes: 240,
  keepPlans: 10,
  lockTimeoutSeconds: 10,
  outputBytes: 24000,
  rows: 100,
  pageRows: 25,
  attributeLimit: 20,
  valueChars: 80,
  maskAttributes: "password|secret|token|private_key|access_key|api_key|credential",
  passEnv: ["TF_", "TOFU_", "AWS_", "ARM_", "GOOGLE_", "CLOUDFLARE_", "DIGITALOCEAN_", "HCLOUD_"],
  fmtDiff: true,
  panelRows: 12,
  panelAttributes: 12,
  statusSegment: true,
  statusFormat: "tf {workspace}",
  statusTone: true,
  chipFormat: "{count} {action}",
  actionLabels: {
    create: "to add",
    update: "to change",
    delete: "to destroy",
    replace: "to replace",
  },
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  planTimeoutSeconds: [1, 3600],
  readTimeoutSeconds: [1, 600],
  applyTimeoutSeconds: [10, 14400],
  planMaxAgeMinutes: [1, 10080],
  keepPlans: [1, 50],
  lockTimeoutSeconds: [0, 600],
  outputBytes: [1000, 64000],
  rows: [1, 200],
  pageRows: [1, 100],
  attributeLimit: [1, 100],
  valueChars: [10, 300],
  panelRows: [1, 60],
  panelAttributes: [1, 60],
};
const TEXTS = ["binary", "dir", "protectedDirs", "protectedWorkspaces", "maskAttributes"] as const;
const FORMATS = ["statusFormat", "chipFormat"] as const;
const BOOLEANS = ["enabled", "fmtDiff", "statusSegment", "statusTone"] as const;
const KNOWN = [
  ...Object.keys(RANGES),
  ...TEXTS,
  ...FORMATS,
  ...BOOLEANS,
  "path",
  "passEnv",
  "protectedApply",
  "actionLabels",
];

const fail = (why: string) => new Error(`Invalid terraform configuration: ${why}`);
export const oneLine = (value: string) => !/[\p{Cc}]/u.test(value);
const regular = (source: string) => {
  try {
    return new RegExp(source, "iu") instanceof RegExp;
  } catch {
    return false;
  }
};

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) throw fail(`unknown ${key}`);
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
  for (const key of [...TEXTS, ...FORMATS]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 1024 || !oneLine(given))
      throw fail(`${key} must be one line of at most 1024 characters`);
    out[key] = given;
  }
  for (const key of BOOLEANS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  const policy = input["protectedApply"];
  if (policy !== undefined) {
    const chosen = POLICIES.find((name) => name === policy);
    if (chosen === undefined) throw fail(`protectedApply is one of ${POLICIES.join(", ")}`);
    out["protectedApply"] = chosen;
  }
  const path = input["path"];
  if (path !== undefined) {
    if (
      !Array.isArray(path) ||
      path.length > 16 ||
      path.some((dir) => typeof dir !== "string" || !dir.startsWith("/") || dir.includes("\0"))
    )
      throw fail("path is a list of up to 16 absolute folders");
    out["path"] = path;
  }
  const pass = input["passEnv"];
  if (pass !== undefined) {
    if (
      !Array.isArray(pass) ||
      pass.length > 32 ||
      pass.some((name) => typeof name !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/u.test(name))
    )
      throw fail("passEnv is a list of up to 32 upper-case variable name prefixes");
    out["passEnv"] = pass;
  }
  const labels = input["actionLabels"];
  if (labels !== undefined) {
    if (typeof labels !== "object" || labels === null || Array.isArray(labels))
      throw fail("actionLabels must be an object");
    const merged = { ...DEFAULTS.actionLabels };
    for (const [name, label] of Object.entries(labels)) {
      const key = ACTIONS.find((action) => action === name);
      if (key === undefined) throw fail(`actionLabels names ${ACTIONS.join(", ")}`);
      if (typeof label !== "string" || label === "" || label.length > 32 || !oneLine(label))
        throw fail(`actionLabels.${key} must be a short line of text`);
      merged[key] = label;
    }
    out["actionLabels"] = merged;
  }
  const config = out;
  if (/\s/u.test(config.binary) || config.binary === "")
    throw fail("binary must be a program name or path");
  if (config.dir === "" || config.dir.startsWith("-") || config.dir.startsWith("/"))
    throw fail("dir must be a folder relative to the workspace");
  for (const key of ["protectedDirs", "protectedWorkspaces", "maskAttributes"] as const)
    if (!regular(config[key])) throw fail(`${key} must be a valid regular expression`);
  return config;
}

/** Whether `text` matches a settings pattern; an empty pattern matches nothing. */
export const matches = (pattern: string, text: string): boolean =>
  pattern !== "" && new RegExp(pattern, "iu").test(text);

/** The text with each `{name}` replaced. */
export const fill = (format: string, values: Readonly<Record<string, string>>): string =>
  format.replaceAll(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
