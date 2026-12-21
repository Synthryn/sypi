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
  /** `each`: a call's results arrive as the children end; `together`: held and returned in one result. */
  readonly deliver: "each" | "together";
  /** Seconds the hold waits for sibling helpers still running; it restarts each time one finishes. 0 is no wait. */
  readonly holdSeconds: number;
  /** Let a spawn start with the parent's conversation so far (`fork`). */
  readonly forkHistory: boolean;
  /** Command line of an ACP agent adapter; empty turns the ACP backend off. */
  readonly acpCommand: string;
}

export const DEFAULTS: Configuration = {
  disabledRoles: [],
  maxDepth: 2,
  pendingJobs: "handoff",
  autoParallel: false,
  completionProbe: true,
  accountPool: undefined,
  roleOverrides: {},
  deliver: "each",
  holdSeconds: 3,
  forkHistory: false,
  acpCommand: "",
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
    deliver,
    holdSeconds,
    forkHistory,
    acpCommand,
  } = input;
  if (deliver !== undefined && deliver !== "each" && deliver !== "together")
    throw fail("deliver must be each or together");
  if (
    holdSeconds !== undefined &&
    !(
      typeof holdSeconds === "number" &&
      Number.isSafeInteger(holdSeconds) &&
      holdSeconds >= 0 &&
      holdSeconds <= 30
    )
  )
    throw fail("holdSeconds must be a whole number from 0 to 30");
  if (forkHistory !== undefined && typeof forkHistory !== "boolean")
    throw fail("forkHistory must be on or off");
  if (acpCommand !== undefined && (typeof acpCommand !== "string" || acpCommand.length > 512))
    throw fail("acpCommand must be a command line of at most 512 characters");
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
    deliver: deliver ?? DEFAULTS.deliver,
    holdSeconds: holdSeconds ?? DEFAULTS.holdSeconds,
    forkHistory: forkHistory ?? DEFAULTS.forkHistory,
    acpCommand: acpCommand?.trim() ?? DEFAULTS.acpCommand,
  };
}
