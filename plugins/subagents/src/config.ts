import { parseOverrides, type AccountPool, type RoleOverride } from "./overrides.ts";

/** Package settings (Settings > Plugins tab > Package settings > Subagents settings); every field is optional. */
export interface Configuration {
  /** Roles that cannot be started, even when the profile binds them (a comma-separated setting). */
  readonly disabledRoles: readonly string[];
  /** How many levels of delegation one request may reach; a child's own spawn counts one deeper. */
  readonly maxDepth: number;
  /**
   * What happens to a finished child's own children that still run: `handoff` reports them,
   * `wait` waits for them first, `cancel` stops them.
   */
  readonly pendingJobs: "handoff" | "wait" | "cancel";
  /** Let the delegate tool take `items` and run the independent groups of them as parallel helpers. */
  readonly autoParallel: boolean;
  /** Re-prompt (or flag) a child that reports completed but stopped early. */
  readonly completionProbe: boolean;
  /** Spread children over the user's approved accounts of their model; `undefined` is off. */
  readonly accountPool: AccountPool | undefined;
  /** Per role: the model, effort, account pool and service tier its children run on. */
  readonly roleOverrides: Readonly<Record<string, RoleOverride>>;
}

export const DEFAULTS: Configuration = {
  disabledRoles: [],
  maxDepth: 2,
  pendingJobs: "handoff",
  autoParallel: false,
  completionProbe: true,
  accountPool: undefined,
  roleOverrides: {},
};

const fail = (why: string) => new Error(`Invalid subagents configuration: ${why}`);
// The stored form of `accountPool` is a choice; "off" is the absent value.
const KNOWN = new Set([...Object.keys(DEFAULTS), "accountPool"]);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.has(key)) throw fail(`unknown ${key}`);
  const {
    disabledRoles,
    maxDepth,
    pendingJobs,
    autoParallel,
    completionProbe,
    accountPool,
    roleOverrides,
  } = input;
  if (autoParallel !== undefined && typeof autoParallel !== "boolean")
    throw fail("autoParallel must be on or off");
  if (completionProbe !== undefined && typeof completionProbe !== "boolean")
    throw fail("completionProbe must be on or off");
  if (disabledRoles !== undefined && typeof disabledRoles !== "string")
    throw fail("disabledRoles must be comma-separated role ids");
  if (
    maxDepth !== undefined &&
    !(
      typeof maxDepth === "number" &&
      Number.isSafeInteger(maxDepth) &&
      maxDepth >= 1 &&
      maxDepth <= 4
    )
  )
    throw fail("maxDepth must be a whole number from 1 to 4");
  if (
    pendingJobs !== undefined &&
    pendingJobs !== "handoff" &&
    pendingJobs !== "wait" &&
    pendingJobs !== "cancel"
  )
    throw fail("pendingJobs must be handoff, wait or cancel");
  if (
    accountPool !== undefined &&
    accountPool !== "off" &&
    accountPool !== "round-robin" &&
    accountPool !== "least-used"
  )
    throw fail("accountPool must be off, round-robin or least-used");
  if (roleOverrides !== undefined && typeof roleOverrides !== "string")
    throw fail("roleOverrides must be role=model effort pool; ...");
  let overrides = DEFAULTS.roleOverrides;
  try {
    if (roleOverrides !== undefined) overrides = parseOverrides(roleOverrides);
  } catch (error) {
    throw fail(`roleOverrides: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    disabledRoles:
      disabledRoles === undefined
        ? DEFAULTS.disabledRoles
        : disabledRoles
            .split(",")
            .map((role) => role.trim())
            .filter(Boolean),
    maxDepth: maxDepth ?? DEFAULTS.maxDepth,
    pendingJobs: pendingJobs ?? DEFAULTS.pendingJobs,
    autoParallel: autoParallel ?? DEFAULTS.autoParallel,
    completionProbe: completionProbe ?? DEFAULTS.completionProbe,
    accountPool: accountPool === "off" ? undefined : accountPool,
    roleOverrides: overrides,
  };
}
