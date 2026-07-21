/**
 * jardopi-subagents/roster — default roster, presets, routing policy, alias
 * resolution, reviewer rule, and the shared per-profile store.
 *
 * Aliases (resolved from first-party vendor docs):
 *   Terra / Sol / Luna = OpenAI GPT-5.6 tiers (`gpt-5.6-terra|sol|luna`),
 *   reachable via the ChatGPT/Codex subscription (Pi provider `openai-codex`);
 *   Fable 5 = Anthropic `claude-fable-5` (API-only).
 * Two presets ship: `personal` (default; roster table, OpenRouter-last) and
 * `work` (OpenRouter DeepSeek v4 Flash, v4 Pro for hard-tier roles,
 * OpenRouter-direct). Everything is editable configuration persisted per
 * profile in `~/.pi/agent/jardopi/subagents.json` (the per-extension store pattern; L3 —
 * its own file, never models.json, never a repo).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import {
  activeProfile,
  jardopiHome,
  readExtConfig,
  readJsonState,
  readProfile,
  updateJsonState,
  writeProfile,
} from "../../core/index.ts";
import type { ConfigCoercer, Profile } from "../../core/index.ts";
import {
  type AgentDef,
  type EffortLevel,
  type FallbackStep,
  isEffortLevel,
  parseAgentDef,
  parseFallbackRef,
  repoAgentsDir,
  type ToolsSpec,
  validateFallbackStep,
} from "./agentdefs.ts";
import {
  type AuthMap,
  type CooldownRegistry,
  type QuirkRegistry,
  readAuthMap,
  type RoutingPolicy,
  stepAvailability,
  stepKey,
  walkFallback,
} from "./auth.ts";
import { WIDGET_FINISHED_TTL_MS } from "./widget.ts";

/** Alias → concrete provider model (build-time resolution). */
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

/**
 * The 14 built-in roster roles, parsed once from repo `agents/*.md` (the source
 * of truth). A missing or malformed repo file simply drops that role
 * from the map; `seedPersonalPreset` fills the gap with a safe default so the
 * roster never crashes on a broken install.
 */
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

/**
 * The flat list a per-profile tool spec collapses to for the STORE: the
 * `base` list of a map, or the list itself. The map's full per-profile shape is
 * a repo-`.md` structural field carried straight to spawn time by
 * `rosterAgentDefs` (like `spawns`/`delegate`), so the store keeps a plain list.
 */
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

/**
 * The default roster table as the personal preset. Role data — model,
 * fallback chain, tools, description — is parsed from the repo
 * `agents/*.md` files (the source of truth), not hand-authored literals.
 */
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

/** Path of the subagents config file (global jardopi state, L3). */
export function subagentsStatePath(): string {
  return join(jardopiHome(), "subagents.json");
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

/** The whole subagents file keyed by profile; per-profile narrowing happens in parsePrefs. */
const SUBAGENTS_STATE_SCHEMA = Type.Record(Type.String(), Type.Unknown());

function readStateFile(): Record<string, unknown> {
  return readJsonState(subagentsStatePath(), SUBAGENTS_STATE_SCHEMA, {});
}

/** Read one profile's subagents prefs (seeded defaults when unset). */
export function readPrefs(profile: string): SubagentsPrefs {
  const prefs = parsePrefs(readStateFile()[profile]);
  const profileFile = readProfile(profile);
  // The profile JSON's `subagentPreset` overrides the stored preset
  // when it names a known preset (the /profile editor writes that field).
  const declared = profileFile?.subagentPreset;
  if (declared !== undefined && prefs.presets[declared] !== undefined) prefs.preset = declared;
  // Overlay the per-role model/effort overrides from `profile.subagents`
  // (profile-first) on top of the store/.md base. Silent here (no ctx) — the
  // session_start lint surfaces a bad override to the user once.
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
  updateJsonState(subagentsStatePath(), SUBAGENTS_STATE_SCHEMA, {}, (all) => {
    next = update(parsePrefs(all[profile]));
    return { ...all, [profile]: next };
  });
  return next;
}

// ---------------------------------------------------------------------------
// Per-role model/effort overrides folded into `profile.subagents`.
//
// The one config surface is the profile. A `subagents` block maps a role id to
// `{ model?, effort? }` — the user's per-role override, layered ON TOP of the
// role's `agents/*.md` default (still the source of truth). Read profile-first
// via core's `readExtConfig`; the pre-existing `subagents.json` store stays the
// migration/fallback base BENEATH the profile (an untouched old override is
// still honoured until the /agents editor rewrites it into the profile block).
//
// A bad override never crashes: a key that is not one of the 14 roles, or a
// model whose provider is unavailable/deauthed, warns ONCE (onBadKey ->
// ctx.ui.notify at session_start) and falls back to the role's `.md` default.
// ---------------------------------------------------------------------------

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

/**
 * Parse a `provider/model` key into its parts (provider = first segment). Kept
 * local to avoid a roster<->ui import cycle (ui imports this module).
 */
function parseModelRef(key: string): { provider: string; model: string } | undefined {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return undefined;
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}

/**
 * The `subagents` block of a profile — an extra key the typed Profile does not
 * declare (index read, matching the other folded config blocks).
 */
function subagentsProfileBlock(profile: string): unknown {
  const parsed = readProfile(profile);
  if (parsed === undefined) return undefined;
  return (parsed as unknown as Record<string, unknown>)["subagents"];
}

/**
 * Per-role coercer: accept a `{ model?, effort? }` object, rejecting a present
 * but malformed model/effort (-> readExtConfig warns + defaults to no override).
 */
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

/**
 * Read + validate the per-role model/effort overrides from `profile.subagents`
 *. Dead-role keys and unavailable/deauthed models warn via `onBadKey`
 * and drop out (the role then falls back to its `.md` default). Used by the
 * session_start lint (onBadKey wired to `ctx.ui.notify`) and by tests.
 */
export function resolveRoleOverrides(
  profile: string,
  cx: OverrideResolveCtx,
): Map<RoleId, RoleOverride> {
  return resolveOverridesFromBlock(subagentsProfileBlock(profile), cx);
}

// ---------------------------------------------------------------------------
// Widget display prefs folded into `profile.subagents.widget` (L10: the
// once-hardcoded 60s finished-row TTL promoted to per-profile config).
// ---------------------------------------------------------------------------

/** Resolved widget display prefs (profile `subagents.widget`). */
export interface WidgetPrefs {
  /** How long a finished row lingers in the belowEditor widget (ms). */
  finishedTtlMs: number;
  /** Hold finished rows until cleared (op:merge/op:prune) instead of expiring. */
  holdFinished: boolean;
}

/** Defaults when the profile sets nothing (mirrors `WIDGET_FINISHED_TTL_MS`). */
export const DEFAULT_WIDGET_PREFS: WidgetPrefs = {
  finishedTtlMs: WIDGET_FINISHED_TTL_MS,
  holdFinished: false,
};

/**
 * Read `profile.subagents.widget` defensively: `finishedTtlS` (seconds, >= 0)
 * and `holdFinished` (boolean). A present-but-bad value warns once per session
 * via `onBadKey` and falls back to its default; an absent one defaults
 * silently. Never throws.
 */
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

/**
 * Persist a per-role model/effort override into `profile.subagents`.
 * `update` receives the role's current stored override and returns the next
 * (an empty result clears the entry). Every other profile field is preserved;
 * an emptied block is dropped so the profile stays clean.
 */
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
    delete block[roleId];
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

/**
 * Fable 5 is flagged for user confirmation: claude-fable-5 is API-only
 * (~$10/$50 per 1M) — a spawn onto it needs an explicit one-time user ack.
 */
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

/** Vendor family of a Pi provider (openai-codex is still OpenAI). */
export function vendorOf(provider: string): string {
  return provider === "openai-codex" ? "openai" : provider;
}

/**
 * The Reviewer rule, enforced in code: cross-vendor ALWAYS — Sonnet 5
 * reviews GPT/Grok output, Sol reviews Claude output — never same-vendor,
 * never `max` effort (clamped to high). Same-session reuse can't happen by
 * construction: every spawn is a fresh child process in its own worktree.
 */
export function pickReviewer(sessionProvider: string): FallbackStep {
  const step =
    vendorOf(sessionProvider) === "anthropic"
      ? resolveAlias({ model: "Sol", effort: "high" })
      : { provider: "anthropic", model: "claude-sonnet-5", effort: "high" as EffortLevel };
  return enforceReviewerRule(step, sessionProvider);
}

/** Clamp + assert the reviewer invariants; throws on a same-vendor pick. */
export function enforceReviewerRule(step: FallbackStep, sessionProvider: string): FallbackStep {
  if (step.provider !== undefined && vendorOf(step.provider) === vendorOf(sessionProvider)) {
    throw new Error(
      `reviewer must be cross-vendor: ${step.provider} reviews ${sessionProvider} output`,
    );
  }
  if (step.effort === "max") return { ...step, effort: "high" };
  return step;
}

/** Routing policy of the active preset for this cwd's profile. */
export function activeRouting(cwd?: string): RoutingPolicy {
  const prefs = readPrefs(activeProfile(cwd));
  return prefs.presets[prefs.preset]?.routing ?? "openrouter-last";
}

/** `provider/model` when the provider is known, else the bare model/alias. */
function stepRef(step: FallbackStep): string {
  return step.provider === undefined ? step.model : `${step.provider}/${step.model}`;
}

/** The active preset's roles as built-in agent defs; prompts come from the repo
 * `agents/*.md` bodies (the source of truth). */
export function rosterAgentDefs(cwd?: string): Map<string, AgentDef> {
  const prefs = readPrefs(activeProfile(cwd));
  const preset = prefs.presets[prefs.preset] ?? seedPersonalPreset();
  const repo = repoRosterDefs();
  const defs = new Map<string, AgentDef>();
  for (const id of ROLE_IDS) {
    const config = preset.roles[id];
    const repoDef = repo.get(id);
    const def: AgentDef = {
      name: id,
      description: config.description,
      tools: [...config.tools],
      model: stepRef(config.model),
      prompt: repoDef?.prompt ?? "",
    };
    if (config.model.effort !== undefined) def.effort = config.model.effort;
    if (config.fallback.length > 0) def.fallback = config.fallback.map((step) => ({ ...step }));
    // `spawns` is a structural delegation constraint, so it stays sourced from
    // the repo `.md` (the source of truth), not the per-profile store.
    if (repoDef?.spawns !== undefined && repoDef.spawns.length > 0) {
      def.spawns = [...repoDef.spawns];
    }
    // `delegate` is likewise a structural spawn-gate constraint,
    // sourced from the repo `.md` source of truth, not the per-profile store.
    if (repoDef?.delegate === true) def.delegate = true;
    // A per-profile tools MAP is structural too — the store can only
    // hold a flat list (its `base`), so the full per-profile shape is sourced
    // from the repo `.md` and carried to spawn time, where the active profile
    // resolves it. A flat repo list stays store-editable (unchanged).
    if (repoDef?.tools !== undefined && !Array.isArray(repoDef.tools)) {
      def.tools = { ...repoDef.tools };
    }
    defs.set(id, def);
  }
  return defs;
}

/**
 * Claude-only collapse: with only a Claude sub authed, roster roles collapse to
 * Claude models (Sonnet 5 / Opus 4.8 / Haiku 4.5) keeping per-agent effort.
 * Reviewer is deliberately absent — cross-vendor is non-negotiable, so it
 * errors instead of collapsing onto the session's own vendor.
 */
export const CLAUDE_COLLAPSE: Readonly<Partial<Record<RoleId, string>>> = {
  general: "claude-sonnet-5",
  orchestrator: "claude-sonnet-5",
  planner: "claude-opus-4-8",
  execution: "claude-sonnet-5",
  "deep-frontend": "claude-opus-4-8",
  "deep-backend": "claude-opus-4-8",
  quick: "claude-haiku-4-5",
  bulk: "claude-haiku-4-5",
  "codebase-search": "claude-haiku-4-5",
  "repo-analyst": "claude-sonnet-5",
  "docs-research": "claude-haiku-4-5",
  "debug-oracle": "claude-opus-4-8",
  "git-glue": "claude-haiku-4-5",
};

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

/**
 * The preset-level OpenRouter backstop: the final resort when a def's
 * whole fallback chain — and any Claude collapse — is exhausted with nothing
 * authed. Routes to OpenRouter DeepSeek v4 (Pro for the hard-tier roles the work
 * preset upgrades, Flash otherwise), so a spawn NEVER dies "not-authed" while
 * OpenRouter is authed. This holds for both presets: the personal preset's
 * openrouter-last policy already defers OpenRouter to last, and a backstop is
 * last by construction, so it never jumps ahead of an authed sub. The reviewer
 * is excluded — its cross-vendor invariant outranks never-failing, so it errors
 * rather than have OpenRouter review OpenRouter output.
 */
export function openrouterBackstop(def: AgentDef): FallbackStep | undefined {
  if (def.name === "reviewer") return undefined;
  const hard = isRoleId(def.name) && HARD_ROLES.has(def.name);
  const step: FallbackStep = {
    provider: "openrouter",
    model: hard ? "deepseek/deepseek-v4-pro" : "deepseek/deepseek-v4-flash",
  };
  if (def.effort !== undefined) step.effort = def.effort;
  return step;
}

/**
 * Resolve a def's model at spawn time: resolve aliases, apply the
 * reviewer rule, walk primary → fallback under the preset's routing policy.
 * Returns the resolved def, or an error string when no provider is available
 * ("engine unavailable" reported distinctly from "not authed"). Defs without
 * a provider-qualified model (plain `.md` defs) pass through untouched —
 * EXCEPT a def named `reviewer`, which always goes through the cross-vendor
 * gate (never pass-through, never same-vendor, never max).
 */
export function resolveSpawnDef(def: AgentDef, options: ResolveOptions): AgentDef | string {
  const now = options.now ?? Date.now();
  const chain: FallbackStep[] = [];
  if (def.model !== undefined) {
    const parsed = parseFallbackRef(def.model);
    if (parsed !== undefined) {
      const step = resolveAlias(parsed);
      if (step.effort === undefined && def.effort !== undefined) step.effort = def.effort;
      chain.push(step);
    }
  }
  for (const raw of def.fallback ?? []) chain.push(resolveAlias(raw));
  let steps = chain.filter((step) => step.provider !== undefined);
  if (def.name === "reviewer") {
    // Reviewer rule BEFORE the plain-def pass-through: a provider-less reviewer
    // def must never bypass the cross-vendor gate. The configured chain keeps
    // only its cross-vendor steps (max clamped to high) and OUTRANKS the
    // built-in pick — e.g. the work preset's OpenRouter DeepSeek reviewer or a
    // /roster edit stays first — with pickReviewer as the final fallback.
    const configured = steps
      .filter(
        (step) =>
          step.provider !== undefined &&
          vendorOf(step.provider) !== vendorOf(options.sessionProvider),
      )
      .map((step) => (step.effort === "max" ? { ...step, effort: "high" as EffortLevel } : step));
    const seen = new Set<string>();
    steps = [...configured, pickReviewer(options.sessionProvider)].filter((step) => {
      const key = stepKey(step);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } else if (steps.length === 0) {
    return def;
  }
  const walked = walkFallback(steps, {
    auth: options.auth,
    routing: options.routing,
    now,
    ...(options.quirks !== undefined ? { quirks: options.quirks } : {}),
    ...(options.cooldowns !== undefined ? { cooldowns: options.cooldowns } : {}),
  });
  let chosen = walked?.step;
  if (chosen === undefined) {
    // Chain exhausted — collapse roster roles onto the Claude sub if authed.
    const collapse = isRoleId(def.name) ? CLAUDE_COLLAPSE[def.name] : undefined;
    if (collapse !== undefined) {
      const step: FallbackStep = { provider: "anthropic", model: collapse };
      if (def.effort !== undefined) step.effort = def.effort;
      if (stepAvailability(step, options.auth, now, options.quirks, options.cooldowns) === "authed")
        chosen = step;
    }
  }
  if (chosen === undefined) {
    // Preset-level OpenRouter backstop: a work machine with ONLY
    // OpenRouter authed must still spawn rather than die "not-authed".
    const backstop = openrouterBackstop(def);
    if (
      backstop !== undefined &&
      stepAvailability(backstop, options.auth, now, options.quirks, options.cooldowns) === "authed"
    ) {
      chosen = backstop;
    }
  }
  if (chosen === undefined) {
    // Truly nothing authed (OpenRouter included) — the original error stands.
    const reasons = steps
      .map(
        (step) =>
          `${stepKey(step)}: ${stepAvailability(step, options.auth, now, options.quirks, options.cooldowns)}`,
      )
      .join(", ");
    return `no available provider for agent "${def.name}" — ${reasons}`;
  }
  const resolved: AgentDef = { ...def, model: stepRef(chosen) };
  if (chosen.effort !== undefined) resolved.effort = chosen.effort;
  else delete resolved.effort;
  return resolved;
}
