/** What one role's children run on, instead of what the role binds; every field is optional. */
export interface RoleOverride {
  /** A `modelReference` from the user's approved models (subagents.allowedModels). */
  readonly model?: string;
  readonly effort?: string;
  readonly accountPool?: AccountPool;
  /** A service tier for the role's requests (`tier:priority`); a model that does not take it ignores it. */
  readonly serviceTier?: string;
}

export type AccountPool = "round-robin" | "least-used";
const POOLS: readonly string[] = ["round-robin", "least-used"];
// The tiers the runtime knows; it refuses any other.
const TIERS: readonly string[] = ["auto", "default", "flex", "priority", "standard_only", "fast"];
const TIER_PREFIX = "tier:";
const EFFORTS: readonly string[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const ROLE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/**
 * `role=model effort pool tier:name; role2=...`: after the `=` come up to four words in any order:
 * an effort (low, high...), `round-robin` or `least-used`, a service tier as `tier:priority`, and
 * anything else is the model.
 */
export function parseOverrides(text: string): Record<string, RoleOverride> {
  const out: Record<string, RoleOverride> = {};
  for (const entry of text.split(";")) {
    if (entry.trim() === "") continue;
    const [role, rest, ...extra] = entry.split("=").map((part) => part.trim());
    if (role === undefined || !ROLE.test(role) || !rest || extra.length > 0)
      throw new Error(`"${entry.trim()}" is not role=model effort pool tier:name`);
    const override: {
      model?: string;
      effort?: string;
      accountPool?: AccountPool;
      serviceTier?: string;
    } = {};
    for (const word of rest.split(/\s+/u)) {
      if (word.startsWith(TIER_PREFIX)) {
        const tier = word.slice(TIER_PREFIX.length);
        if (!TIERS.includes(tier))
          throw new Error(`"${tier}" is not a service tier (${TIERS.join(", ")})`);
        override.serviceTier = tier;
      } else if (POOLS.includes(word)) override.accountPool = word as AccountPool;
      else if (EFFORTS.includes(word)) override.effort = word;
      else if (override.model === undefined) override.model = word;
      else throw new Error(`"${entry.trim()}" names two models`);
    }
    out[role] = override;
  }
  return out;
}

/** The `serviceTier` a spawn asks for is the role's alone and needs no model; the rest is `modelChoice`. */
export function spawnChoice(
  task: { readonly model?: string; readonly effort?: string },
  role: { readonly modelReference: string; readonly effort: string | null },
  override: RoleOverride | undefined,
  pool: AccountPool | undefined,
  approved: readonly { readonly model: string; readonly efforts: readonly string[] }[],
): { model?: string; effort?: string; accountPool?: AccountPool; serviceTier?: string } {
  return {
    ...modelChoice(task, role, override, pool, approved),
    ...(override?.serviceTier === undefined ? {} : { serviceTier: override.serviceTier }),
  };
}

function modelChoice(
  task: { readonly model?: string; readonly effort?: string },
  role: { readonly modelReference: string; readonly effort: string | null },
  override: RoleOverride | undefined,
  pool: AccountPool | undefined,
  approved: readonly { readonly model: string; readonly efforts: readonly string[] }[],
): { model?: string; effort?: string; accountPool?: AccountPool } {
  const accountPool = override?.accountPool ?? pool;
  const own =
    task.model === undefined &&
    override?.model === undefined &&
    accountPool !== undefined &&
    approved.some((entry) => entry.model === role.modelReference);
  const model = task.model ?? override?.model ?? (own ? role.modelReference : undefined);
  if (model === undefined) return {};
  // Naming a model resets effort, so a role's effort only follows a model it was written for.
  const roleEffort = own ? (role.effort ?? undefined) : undefined;
  const effort =
    task.effort ?? (task.model === undefined ? (override?.effort ?? roleEffort) : undefined);
  const known = approved.find((entry) => entry.model === model)?.efforts;
  return {
    model,
    ...(effort !== undefined && (task.effort !== undefined || known?.includes(effort) !== false)
      ? { effort }
      : {}),
    ...(accountPool === undefined ? {} : { accountPool }),
  };
}
