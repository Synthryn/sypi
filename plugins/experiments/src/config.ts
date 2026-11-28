/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the tools and the request hook work at all. */
  readonly enabled: boolean;
  /** Prefix of the branch a new experiment session works on. */
  readonly branchPrefix: string;
  /** Whether a new session switches to its own branch (otherwise it works on the current one). */
  readonly createBranch: boolean;
  /** Whether init accepts a tree with uncommitted tracked changes (they would be reverted or committed with a run). */
  readonly allowDirty: boolean;
  /** Whether a discarded, crashed or failed run puts the files it changed back. */
  readonly revertOnDiscard: boolean;
  /** Whether committing a kept run skips the repository's commit hooks. */
  readonly skipHooks: boolean;
  /** Start of every commit message a kept run makes. */
  readonly commitPrefix: string;
  /** Seconds a benchmark may run before it is stopped. */
  readonly timeoutSeconds: number;
  /** Bytes of the end of a benchmark's output given back to the model. */
  readonly outputBytes: number;
  /** Runs per session before `experiments.run` refuses; 0 means no limit. */
  readonly maxRuns: number;
  /** Whether each model request is told the state of an active session. */
  readonly injectState: boolean;
  /** Recent runs listed in that note. */
  readonly recentInPrompt: number;
  /** Runs drawn in the panel, newest first. */
  readonly runsShown: number;
  /** Folders searched for programs before the usual ones (the project's node_modules/.bin always is first). */
  readonly path: readonly string[];
}

export const DEFAULTS: Configuration = {
  enabled: true,
  branchPrefix: "experiments/",
  createBranch: true,
  allowDirty: false,
  revertOnDiscard: true,
  skipHooks: false,
  commitPrefix: "experiment",
  timeoutSeconds: 600,
  outputBytes: 6000,
  maxRuns: 0,
  injectState: true,
  recentInPrompt: 5,
  runsShown: 12,
  path: [],
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  timeoutSeconds: [1, 3600],
  outputBytes: [500, 8000],
  maxRuns: [0, 1000],
  recentInPrompt: [0, 20],
  runsShown: [1, 40],
};
const FLAGS = [
  "enabled",
  "createBranch",
  "allowDirty",
  "revertOnDiscard",
  "skipHooks",
  "injectState",
] as const;
const TEXTS = ["branchPrefix", "commitPrefix"] as const;

const fail = (why: string) => new Error(`Invalid experiments configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [...Object.keys(RANGES), ...FLAGS, ...TEXTS, "path"];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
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
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    // Both end up in a git ref or a commit subject: no spaces, controls or ref syntax.
    if (typeof given !== "string" || given.length > 40 || !/^[\w./-]*$/u.test(given))
      throw fail(`${key} must be up to 40 letters, digits, dots, dashes, slashes or underscores`);
    if (key === "commitPrefix" && given === "") throw fail("commitPrefix must not be empty");
    out[key] = given;
  }
  const path = input["path"];
  if (path !== undefined) {
    if (
      !Array.isArray(path) ||
      path.length > 64 ||
      path.some(
        (entry) => typeof entry !== "string" || !entry.startsWith("/") || entry.length > 128,
      )
    )
      throw fail("path must be a list of up to 64 absolute folders");
    out["path"] = path;
  }
  return out as unknown as Configuration;
}
