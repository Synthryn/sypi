import { CATALOG, IMPACTS, type Impact } from "./catalog.ts";

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the panel, command and tool work at all. */
  readonly enabled: boolean;
  /** Whether the model may call `a11y.audit`. */
  readonly modelTool: boolean;
  /** The page audited when no target is given. */
  readonly defaultUrl: string;
  /** Whether addresses other than loopback ones may be audited. */
  readonly allowRemote: boolean;
  /** Browser executable; empty looks for Chrome, Chromium, Edge or Brave. */
  readonly engine: string;
  /** Folders searched for the browser before the usual install folders. */
  readonly pathFolders: readonly string[];
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  /** Seconds the page may run after loading before it is judged. */
  readonly settleSeconds: number;
  /** Seconds a whole audit may take. */
  readonly timeoutSeconds: number;
  /** The least severe impact reported. */
  readonly minImpact: Impact;
  /** Rule ids never checked. */
  readonly disabledRules: readonly string[];
  /** Contrast ratios in tenths (45 means 4.5:1) for normal and large text. */
  readonly contrastNormal: number;
  readonly contrastLarge: number;
  /** Elements kept per rule and the characters of their HTML snippet. */
  readonly nodesPerRule: number;
  readonly snippetChars: number;
  /** The most rules and elements per rule the model's result lists. */
  readonly toolRules: number;
  readonly toolNodes: number;
  /** The most rules and elements per rule the panel lists. */
  readonly panelRules: number;
  readonly panelNodes: number;
  /** Show each element's HTML in the panel. */
  readonly panelSnippets: boolean;
  /** Offer a button that writes a message asking the agent to fix a rule's violations. */
  readonly askAgent: boolean;
  /** Largest html file, in kilobytes, `path` may name. */
  readonly maxFileKilobytes: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  modelTool: true,
  defaultUrl: "http://localhost:3000/",
  allowRemote: false,
  engine: "",
  pathFolders: [],
  viewportWidth: 1280,
  viewportHeight: 800,
  settleSeconds: 1,
  timeoutSeconds: 30,
  minImpact: "minor",
  disabledRules: [],
  contrastNormal: 45,
  contrastLarge: 30,
  nodesPerRule: 10,
  snippetChars: 160,
  toolRules: 30,
  toolNodes: 3,
  panelRules: 12,
  panelNodes: 2,
  panelSnippets: true,
  askAgent: true,
  maxFileKilobytes: 1024,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  viewportWidth: [200, 3840],
  viewportHeight: [200, 4000],
  settleSeconds: [0, 30],
  timeoutSeconds: [5, 120],
  contrastNormal: [30, 210],
  contrastLarge: [30, 210],
  nodesPerRule: [1, 50],
  snippetChars: [40, 1000],
  toolRules: [1, 50],
  toolNodes: [0, 10],
  panelRules: [1, 40],
  panelNodes: [0, 5],
  maxFileKilobytes: [10, 4096],
};
const FLAGS = ["enabled", "modelTool", "allowRemote", "panelSnippets", "askAgent"] as const;
const TEXTS = ["defaultUrl", "engine"] as const;
const IDS = new Set(CATALOG.map((info) => info.id));

const fail = (why: string) => new Error(`Invalid a11y-audit configuration: ${why}`);
const whole = (given: unknown, min: number, max: number): given is number =>
  typeof given === "number" && Number.isSafeInteger(given) && given >= min && given <= max;

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...FLAGS,
    ...TEXTS,
    "pathFolders",
    "minImpact",
    "disabledRules",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (!whole(given, min, max)) throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 1024 || given.includes("\0"))
      throw fail(`${key} must be text of at most 1024 characters`);
    out[key] = given.trim();
  }
  const impact = input["minImpact"];
  if (impact !== undefined) {
    if (!IMPACTS.includes(impact as Impact)) throw fail(`minImpact must be ${IMPACTS.join(", ")}`);
    out["minImpact"] = impact;
  }
  const disabled = input["disabledRules"];
  if (disabled !== undefined) {
    if (
      !Array.isArray(disabled) ||
      disabled.length > 64 ||
      disabled.some((id) => typeof id !== "string" || !IDS.has(id))
    )
      throw fail("disabledRules must list rule ids this package checks");
    out["disabledRules"] = disabled;
  }
  const folders = input["pathFolders"];
  if (folders !== undefined) {
    if (
      !Array.isArray(folders) ||
      folders.length > 32 ||
      folders.some((f) => typeof f !== "string" || f.length > 256 || !f.startsWith("/"))
    )
      throw fail("pathFolders must be up to 32 absolute folders");
    out["pathFolders"] = folders;
  }
  return out as unknown as Configuration;
}
