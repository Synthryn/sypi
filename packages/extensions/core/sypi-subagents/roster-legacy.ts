/**
 * sypi-subagents/roster-legacy — the retired per-profile roster store, kept as a
 * local test-helper module.
 *
 * The product now owns the roster surface (subagent-host-policy,
 * subagent-roster-preferences, and the subagent-* extension-api exports), and
 * the shipped extension reads it through those. The legacy `subagents.json`
 * per-profile store, its alias table, and its personal/work preset builders
 * predate that absorption and have no product equivalent in the extension-api surface, so this
 * module carries them byte-for-byte for the ported suite. Production code must not import this module.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  getAgentDir,
  readAtomicStateObject,
  updateAtomicStateObject,
  readProfileDocument,
  writeProfileDocument,
  setActiveProfile as setActiveProfileDoc,
  resolveActiveProfileName,
  readExtConfig,
  type ConfigCoercer,
  type Profile,
  type SubagentAgentDef as AgentDef,
  type SubagentEffortLevel as EffortLevel,
  type SubagentFallbackStep as FallbackStep,
  isSubagentEffortLevel as isEffortLevel,
  parseSubagentDefinition as parseAgentDef,
  parseSubagentFallbackRef as parseFallbackRef,
  getBundledRosterDir as repoAgentsDir,
  type ToolsSpec,
  validateSubagentFallbackStep as validateFallbackStep,
  type SubagentAuthMap as AuthMap,
  type SubagentCooldownRegistry as CooldownRegistry,
  type SubagentQuirkRegistry as QuirkRegistry,
  type SubagentRoutingPolicy as RoutingPolicy,
  readSubagentAuthMap as readAuthMap,
  subagentStepAvailability as stepAvailability,
} from "@synthryn/sypi-coding-agent/extension-api";

// ── seed lifecycle re-export (child-process tests import this module by URL) ──

/** Re-exported so tsx child-process tests can drive the seed lifecycle from this module. */
// oxlint-disable import/named -- oxlint cannot trace these named re-exports through the compiled extension-api barrel in a .js file; the exports exist at runtime and the .ts source passes
export {
  markRosterFileEdited,
  seedSubagentRoster as seedRoster,
} from "@synthryn/sypi-coding-agent/extension-api";

// ── legacy profile facade (product: readProfileDocument/writeProfileDocument) ──

/** Read one profile's stored body; undefined when absent or unparsable. */
export function readProfile(name: string): Profile | undefined {
  const body = readProfileDocument(getAgentDir(), name);
  if (body === undefined) return undefined;
  return { name, ...body } as Profile;
}

/** Write one profile file, seeding the editor `$schema` pointer at the top. */
export function writeProfile(profile: Profile): void {
  const { name, ...body } = profile;
  writeProfileDocument(getAgentDir(), name, body);
}

/** Switch the active profile (validates the profile file exists). */
export function setActiveProfile(name: string): void {
  setActiveProfileDoc(getAgentDir(), name);
}

/** The active profile name for one cwd, project layer aware. */
export function activeProfile(cwd?: string): string {
  return resolveActiveProfileName(cwd ?? ".");
}

// ── legacy state-file primitives (product: readAtomicStateObject) ──

function readStateFile(): Record<string, unknown> {
  try {
    return readAtomicStateObject(subagentsStatePath()) ?? {};
  } catch {
    return {}; // absent or corrupt file — seeded defaults answer
  }
}

function updateStateFile(
  mutate: (all: Record<string, unknown>) => Record<string, unknown>,
): Record<string, unknown> {
  return updateAtomicStateObject(subagentsStatePath(), (current) => mutate(current ?? {}));
}

/** Alias → concrete provider model. Terra/Sol/Luna = OpenAI GPT-5.6 tiers via
 *  the ChatGPT/Codex subscription; Fable 5 = Anthropic claude-fable-5 (API-only). */
export const ALIAS_MODELS: Readonly<Record<string, { provider: string; model: string }>> = {
  terra: { provider: "openai-codex", model: "gpt-5.6-terra" },
  sol: { provider: "openai-codex", model: "gpt-5.6-sol" },
  luna: { provider: "openai-codex", model: "gpt-5.6-luna" },
  "fable 5": { provider: "anthropic", model: "claude-fable-5" },
};

/** Resolve a user alias to its concrete step; concrete steps pass through. */
export function resolveAlias(step: FallbackStep): FallbackStep {
  if (step.provider !== undefined) return step;
  const concrete = ALIAS_MODELS[step.model.toLowerCase()];
  if (concrete === undefined) return step;
  const resolved: FallbackStep = { provider: concrete.provider, model: concrete.model };
  if (step.effort !== undefined) resolved.effort = step.effort;
  return resolved;
}

export const ROLE_IDS = [
  "general",
  "orchestrator",
  "planner",
  "execution",
  "deep-frontend",
  "deep-backend",
  "reviewer",
  "quick",
  "bulk",
  "codebase-search",
  "repo-analyst",
  "docs-research",
  "debug-oracle",
  "git-glue",
] as const;

export type RoleId = (typeof ROLE_IDS)[number];

export function isRoleId(value: string): value is RoleId {
  return (ROLE_IDS as readonly string[]).includes(value);
}

export interface RoleConfig {
  description: string;
  /** Primary model (concrete after seeding). */
  model: FallbackStep;
  /** Ordered fallback chain, walked when auth is missing. */
  fallback: FallbackStep[];
  /** Least-privilege tool allow-list — ONLY what the role's job requires. */
  tools: string[];
  /** Hard-tier role — the work preset upgrades these to DeepSeek v4 Pro. */
  hard: boolean;
  /** User-added custom models (`provider/model` keys), offered when authed. */
  customModels: string[];
}

export interface PresetConfig {
  routing: RoutingPolicy;
  roles: Record<RoleId, RoleConfig>;
}

export interface SubagentsPrefs {
  /** Active preset name. */
  preset: string;
  presets: Record<string, PresetConfig>;
  /** `provider/model` keys the user has cost-confirmed (e.g. Fable 5). */
  confirmedModels: string[];
}

/** Built-in roster roles the work preset upgrades to DeepSeek v4 Pro. */
const HARD_ROLES: ReadonlySet<RoleId> = new Set(["deep-frontend", "deep-backend", "debug-oracle"]);

/** The built-in roster roles, parsed once from repo `agents/*.md`. A missing
 *  or malformed file drops that role; `seedPersonalPreset` fills the gap. */
let repoDefsCache: Map<RoleId, AgentDef> | undefined;
export function repoRosterDefs(): Map<RoleId, AgentDef> {
  if (repoDefsCache !== undefined) return repoDefsCache;
  const dir = repoAgentsDir();
  const map = new Map<RoleId, AgentDef>();
  for (const id of ROLE_IDS) {
    try {
      map.set(id, parseAgentDef(readFileSync(join(dir, `${id}.md`), "utf8"), id));
    } catch {
      // missing/malformed repo file — role falls back to a safe default below
    }
  }
  repoDefsCache = map;
  return map;
}

/** The flat list a per-profile tool spec collapses to for the store: the
 *  `base` list of a map, or the list itself. */
function toolBaseList(tools: ToolsSpec | undefined): string[] {
  if (tools === undefined) return [];
  if (Array.isArray(tools)) return tools;
  return tools["base"] ?? [];
}

/** Build a preset RoleConfig from a parsed `.md` def (resolving any aliases). */
function roleConfigFromDef(id: RoleId, def: AgentDef): RoleConfig {
  const parsed = def.model !== undefined ? parseFallbackRef(def.model) : undefined;
  const model: FallbackStep =
    parsed !== undefined ? resolveAlias(parsed) : { model: def.model ?? "" };
  if (model.effort === undefined && def.effort !== undefined) model.effort = def.effort;
  return {
    description: def.description,
    model,
    fallback: (def.fallback ?? []).map(resolveAlias),
    tools: toolBaseList(def.tools),
    hard: HARD_ROLES.has(id),
    customModels: [],
  };
}

/** Safe default for a role whose repo `.md` is missing/malformed. */
function fallbackRoleConfig(id: RoleId): RoleConfig {
  return {
    description: "",
    model: { provider: "anthropic", model: "claude-sonnet-5" },
    fallback: [],
    tools: ["read"],
    hard: HARD_ROLES.has(id),
    customModels: [],
  };
}

/** The default roster table as the personal preset, parsed from the repo
 *  `agents/*.md` files rather than hand-authored literals. */
export function seedPersonalPreset(): PresetConfig {
  const repo = repoRosterDefs();
  const roles = {} as Record<RoleId, RoleConfig>;
  for (const id of ROLE_IDS) {
    const def = repo.get(id);
    roles[id] = def !== undefined ? roleConfigFromDef(id, def) : fallbackRoleConfig(id);
  }
  return { routing: "openrouter-last", roles };
}

/** Work preset: OpenRouter DeepSeek v4 Flash; v4 Pro for hard-tier roles. */
export function seedWorkPreset(): PresetConfig {
  const personal = seedPersonalPreset();
  const roles = {} as Record<RoleId, RoleConfig>;
  for (const id of ROLE_IDS) {
    const base = personal.roles[id];
    const model: FallbackStep = {
      provider: "openrouter",
      model: base.hard ? "deepseek/deepseek-v4-pro" : "deepseek/deepseek-v4-flash",
    };
    if (base.model.effort !== undefined) model.effort = base.model.effort;
    roles[id] = { ...base, model, fallback: [] };
  }
  return { routing: "openrouter-direct", roles };
}

export function seedPrefs(): SubagentsPrefs {
  return {
    preset: "personal",
    presets: { personal: seedPersonalPreset(), work: seedWorkPreset() },
    confirmedModels: [],
  };
}

/** Path of the subagents config file (global sypi state). */
export function subagentsStatePath(): string {
  return join(getAgentDir(), "subagents.json");
}

function parseRoleConfig(value: unknown, seed: RoleConfig): RoleConfig {
  if (typeof value !== "object" || value === null) return seed;
  const record = value as Record<string, unknown>;
  const config: RoleConfig = { ...seed, fallback: [...seed.fallback] };
  if (typeof record["description"] === "string") config.description = record["description"];
  const model = validateFallbackStep(record["model"]);
  if (model !== undefined) config.model = model;
  if (Array.isArray(record["fallback"])) {
    config.fallback = record["fallback"]
      .map(validateFallbackStep)
      .filter((step): step is FallbackStep => step !== undefined);
  }
  if (Array.isArray(record["tools"])) {
    config.tools = record["tools"].filter((tool): tool is string => typeof tool === "string");
  }
  if (typeof record["hard"] === "boolean") config.hard = record["hard"];
  if (Array.isArray(record["customModels"])) {
    config.customModels = record["customModels"].filter(
      (key): key is string => typeof key === "string",
    );
  }
  return config;
}

function parsePreset(value: unknown, seed: PresetConfig): PresetConfig {
  if (typeof value !== "object" || value === null) return seed;
  const record = value as Record<string, unknown>;
  const routing: RoutingPolicy =
    record["routing"] === "openrouter-direct" || record["routing"] === "openrouter-last"
      ? record["routing"]
      : seed.routing;
  const rolesRaw = record["roles"];
  const roles = {} as Record<RoleId, RoleConfig>;
  for (const id of ROLE_IDS) {
    const raw =
      typeof rolesRaw === "object" && rolesRaw !== null
        ? (rolesRaw as Record<string, unknown>)[id]
        : undefined;
    roles[id] = parseRoleConfig(raw, seed.roles[id]);
  }
  return { routing, roles };
}

/** Narrow one profile's raw JSON into valid prefs (seeds fill the gaps). */
export function parsePrefs(value: unknown): SubagentsPrefs {
  const seeded = seedPrefs();
  if (typeof value !== "object" || value === null) return seeded;
  const record = value as Record<string, unknown>;
  const presetsRaw = record["presets"];
  const presets: Record<string, PresetConfig> = {};
  if (typeof presetsRaw === "object" && presetsRaw !== null) {
    for (const [name, raw] of Object.entries(presetsRaw)) {
      const seed = name === "work" ? seedWorkPreset() : seedPersonalPreset();
      presets[name] = parsePreset(raw, seed);
    }
  }
  presets["personal"] ??= seeded.presets["personal"] as PresetConfig;
  presets["work"] ??= seeded.presets["work"] as PresetConfig;
  const preset =
    typeof record["preset"] === "string" && presets[record["preset"]] !== undefined
      ? record["preset"]
      : "personal";
  const confirmedModels = Array.isArray(record["confirmedModels"])
    ? record["confirmedModels"].filter((key): key is string => typeof key === "string")
    : [];
  return { preset, presets, confirmedModels };
}

/** Read one profile's subagents prefs (seeded defaults when unset). */
export function readPrefs(profile: string): SubagentsPrefs {
  const prefs = parsePrefs(readStateFile()[profile]);
  const profileFile = readProfile(profile);
  const declared = profileFile?.subagentPreset;
  if (declared !== undefined && prefs.presets[declared] !== undefined) prefs.preset = declared;
  // Overlay per-role overrides on top of the store/.md base; silent here
  // (no ctx) — the session_start lint surfaces a bad override once.
  const block =
    profileFile === undefined
      ? undefined
      : (profileFile as unknown as Record<string, unknown>)["subagents"];
  if (block !== undefined) applyRoleOverrides(prefs, block);
  return prefs;
}

/** Update one profile's prefs read-modify-write under a lock; other profiles untouched. */
export function updatePrefs(
  profile: string,
  update: (prefs: SubagentsPrefs) => SubagentsPrefs,
): SubagentsPrefs {
  let next = seedPrefs();
  updateStateFile((all) => {
    next = update(parsePrefs(all[profile]));
    return { ...all, [profile]: next };
  });
  return next;
}

// Per-role model/effort overrides folded into `profile.subagents`: a block
// maps a role id to `{ model?, effort? }`, layered on top of the role's
// `agents/*.md` default. A bad override (unknown role key, unavailable
// model) never crashes — it warns once via onBadKey and falls back.

/** A validated, availability-checked per-role override from `profile.subagents`. */
export interface RoleOverride {
  /** Provider + model — present only when the model's provider is authed. */
  model?: { provider: string; model: string };
  effort?: EffortLevel;
}

/** The raw (structurally-validated) block entry, before the auth check. */
type RoleOverrideRaw = { model?: string; effort?: EffortLevel };

/**
 * Context for resolving overrides: the auth map + clock drive the availability
 * check; `onBadKey` (when wired) surfaces a bad override to the user once.
 */
export interface OverrideResolveCtx {
  auth: AuthMap;
  now: number;
  onBadKey?: (message: string, key: string) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Non-role keys reserved inside `profile.subagents` (never "unknown role"). */
const SUBAGENTS_RESERVED_KEYS: ReadonlySet<string> = new Set(["widget"]);

/** Parse a `provider/model` key into its parts. Kept local to avoid a
 *  roster<->ui import cycle (ui imports this module). */
function parseModelRef(key: string): { provider: string; model: string } | undefined {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return undefined;
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}

/** The `subagents` block of a profile — an extra key the typed Profile
 *  doesn't declare (index read, matching the other folded config blocks). */
function subagentsProfileBlock(profile: string): unknown {
  const parsed = readProfile(profile);
  if (parsed === undefined) return undefined;
  return (parsed as unknown as Record<string, unknown>)["subagents"];
}

/** Accept a `{ model?, effort? }` object, rejecting a present but malformed
 *  model/effort (readExtConfig then warns + defaults to no override). */
function roleOverrideCoercer(raw: unknown): RoleOverrideRaw | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: RoleOverrideRaw = {};
  const model = raw["model"];
  if (model !== undefined) {
    if (typeof model !== "string" || parseModelRef(model) === undefined) return undefined;
    out.model = model;
  }
  const effort = raw["effort"];
  if (effort !== undefined) {
    if (typeof effort !== "string" || !isEffortLevel(effort)) return undefined;
    out.effort = effort;
  }
  return out;
}

/** Resolve the per-role overrides from an already-read `subagents` block. */
function resolveOverridesFromBlock(
  block: unknown,
  cx: OverrideResolveCtx,
): Map<RoleId, RoleOverride> {
  const out = new Map<RoleId, RoleOverride>();
  if (block === undefined) return out;
  if (!isPlainObject(block)) {
    cx.onBadKey?.(
      `profile setting "subagents" is invalid (expected an object) — ignored`,
      "subagents",
    );
    return out;
  }
  // A key that names no known role is a mistype — warn, then ignore it.
  // Reserved non-role keys (the widget block) are config, not mistypes.
  for (const key of Object.keys(block)) {
    if (!isRoleId(key) && !SUBAGENTS_RESERVED_KEYS.has(key)) {
      cx.onBadKey?.(`profile setting "subagents.${key}" names an unknown role — ignored`, key);
    }
  }
  const defaults = {} as Record<RoleId, RoleOverrideRaw>;
  const coercers = {} as Record<RoleId, ConfigCoercer<RoleOverrideRaw>>;
  for (const id of ROLE_IDS) {
    defaults[id] = {};
    coercers[id] = roleOverrideCoercer;
  }
  const raw = readExtConfig<Record<RoleId, RoleOverrideRaw>>(block, coercers, defaults, {
    ...(cx.onBadKey !== undefined ? { onBadKey: cx.onBadKey } : {}),
    scope: "subagents",
  });
  for (const id of ROLE_IDS) {
    const entry = raw[id];
    const resolved: RoleOverride = {};
    if (entry.effort !== undefined) resolved.effort = entry.effort;
    if (entry.model !== undefined) {
      const step = parseModelRef(entry.model);
      if (step !== undefined && stepAvailability(step, cx.auth, cx.now) === "authed") {
        resolved.model = step;
      } else {
        cx.onBadKey?.(
          `profile setting "subagents.${id}" names an unavailable model "${entry.model}" — using the role default`,
          id,
        );
      }
    }
    if (resolved.model !== undefined || resolved.effort !== undefined) out.set(id, resolved);
  }
  return out;
}

// Widget display prefs folded into `profile.subagents.widget`.

/** Resolved widget display prefs (profile `subagents.widget`). */
export interface WidgetPrefs {
  /** How long a finished row lingers in the belowEditor widget (ms). */
  finishedTtlMs: number;
  /** Hold finished rows until cleared (op:merge/op:prune) instead of expiring. */
  holdFinished: boolean;
}

/** Default finished-row linger, tunable per profile via `subagents.widget.finishedTtlS`. */
export const WIDGET_FINISHED_TTL_MS = 60_000;

/** Defaults when the profile sets nothing. */
export const DEFAULT_WIDGET_PREFS: WidgetPrefs = {
  finishedTtlMs: WIDGET_FINISHED_TTL_MS,
  holdFinished: false,
};

/** A bad value warns once via `onBadKey` and falls back to its default; an
 *  absent one defaults silently. */
export function readWidgetPrefs(
  profile: string,
  onBadKey?: (message: string, key: string) => void,
): WidgetPrefs {
  const block = subagentsProfileBlock(profile);
  const widget = isPlainObject(block) ? block["widget"] : undefined;
  const raw = readExtConfig<{ finishedTtlS: number; holdFinished: boolean }>(
    widget,
    {
      finishedTtlS: (value) =>
        typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined,
      holdFinished: (value) => (typeof value === "boolean" ? value : undefined),
    },
    { finishedTtlS: WIDGET_FINISHED_TTL_MS / 1000, holdFinished: false },
    { scope: "subagents.widget", ...(onBadKey !== undefined ? { onBadKey } : {}) },
  );
  return { finishedTtlMs: raw.finishedTtlS * 1000, holdFinished: raw.holdFinished };
}

/** Overlay the profile overrides onto the active preset's roles (silent). */
function applyRoleOverrides(prefs: SubagentsPrefs, block: unknown): void {
  const overrides = resolveOverridesFromBlock(block, { auth: readAuthMap(), now: Date.now() });
  if (overrides.size === 0) return;
  const preset = prefs.presets[prefs.preset];
  if (preset === undefined) return;
  for (const [id, override] of overrides) {
    const model: FallbackStep = { ...preset.roles[id].model };
    if (override.model !== undefined) {
      model.provider = override.model.provider;
      model.model = override.model.model;
    }
    if (override.effort !== undefined) model.effort = override.effort;
    preset.roles[id].model = model;
  }
}

/** Persist a per-role override into `profile.subagents`. `update` receives
 *  the current override and returns the next (empty clears the entry). */
export function setRoleOverride(
  profile: string,
  roleId: RoleId,
  update: (current: RoleOverrideRaw) => RoleOverrideRaw,
): void {
  const existing: Profile = readProfile(profile) ?? { name: profile };
  const record = { ...(existing as unknown as Record<string, unknown>) };
  const blockRaw = record["subagents"];
  const block: Record<string, unknown> = isPlainObject(blockRaw) ? { ...blockRaw } : {};
  const currentEntry = block[roleId];
  const current: RoleOverrideRaw = {};
  if (isPlainObject(currentEntry)) {
    if (typeof currentEntry["model"] === "string") current.model = currentEntry["model"];
    const effort = currentEntry["effort"];
    if (typeof effort === "string" && isEffortLevel(effort)) current.effort = effort;
  }
  const next = update(current);
  if (next.model === undefined && next.effort === undefined) {
    Reflect.deleteProperty(block, roleId);
  } else {
    const entry: Record<string, unknown> = {};
    if (next.model !== undefined) entry["model"] = next.model;
    if (next.effort !== undefined) entry["effort"] = next.effort;
    block[roleId] = entry;
  }
  if (Object.keys(block).length === 0) delete record["subagents"];
  else record["subagents"] = block;
  writeProfile(record as unknown as Profile);
}

/** claude-fable-5 is API-only (~$10/$50 per 1M) — a spawn onto it needs an
 *  explicit one-time user ack. */
export function requiresCostConfirmation(modelRef: string): boolean {
  const slash = modelRef.indexOf("/");
  const model = slash === -1 ? modelRef : modelRef.slice(slash + 1);
  return model === "claude-fable-5";
}

/** Has the user already cost-confirmed this `provider/model` for the profile? */
export function isModelConfirmed(profile: string, modelRef: string): boolean {
  return readPrefs(profile).confirmedModels.includes(modelRef);
}

/** Persist the user's cost confirmation for a model (per profile). */
export function confirmModel(profile: string, modelRef: string): void {
  updatePrefs(profile, (prefs) =>
    prefs.confirmedModels.includes(modelRef)
      ? prefs
      : { ...prefs, confirmedModels: [...prefs.confirmedModels, modelRef] },
  );
}

/** Routing policy of the active preset for this cwd's profile. */
export function activeRouting(cwd?: string): RoutingPolicy {
  const prefs = readPrefs(activeProfile(cwd));
  return prefs.presets[prefs.preset]?.routing ?? "openrouter-last";
}

export interface ResolveOptions {
  auth: AuthMap;
  routing: RoutingPolicy;
  /** Provider of the model running THIS session (drives the reviewer rule). */
  sessionProvider: string;
  quirks?: QuirkRegistry;
  /** Runtime-exhaustion registry: cooling-down providers are skipped. */
  cooldowns?: CooldownRegistry;
  now?: number;
}
