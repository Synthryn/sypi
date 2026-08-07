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
  isSubagentEffortLevel as isEffortLevel,
  parseSubagentDefinition as parseAgentDef,
  parseSubagentFallbackRef as parseFallbackRef,
  getBundledRosterDir as repoAgentsDir,
  validateSubagentFallbackStep as validateFallbackStep,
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
export function readProfile(name) {
  const body = readProfileDocument(getAgentDir(), name);
  if (body === undefined) return undefined;
  return { name, ...body };
}
/** Write one profile file, seeding the editor `$schema` pointer at the top. */
export function writeProfile(profile) {
  const { name, ...body } = profile;
  writeProfileDocument(getAgentDir(), name, body);
}
/** Switch the active profile (validates the profile file exists). */
export function setActiveProfile(name) {
  setActiveProfileDoc(getAgentDir(), name);
}
/** The active profile name for one cwd, project layer aware. */
export function activeProfile(cwd) {
  return resolveActiveProfileName(cwd ?? ".");
}
// ── legacy state-file primitives (product: readAtomicStateObject) ──
function readStateFile() {
  try {
    return readAtomicStateObject(subagentsStatePath()) ?? {};
  } catch {
    return {}; // absent or corrupt file — seeded defaults answer
  }
}
function updateStateFile(mutate) {
  return updateAtomicStateObject(subagentsStatePath(), (current) => mutate(current ?? {}));
}
/** Alias → concrete provider model. Terra/Sol/Luna = OpenAI GPT-5.6 tiers via
 *  the ChatGPT/Codex subscription; Fable 5 = Anthropic claude-fable-5 (API-only). */
export const ALIAS_MODELS = {
  terra: { provider: "openai-codex", model: "gpt-5.6-terra" },
  sol: { provider: "openai-codex", model: "gpt-5.6-sol" },
  luna: { provider: "openai-codex", model: "gpt-5.6-luna" },
  "fable 5": { provider: "anthropic", model: "claude-fable-5" },
};
/** Resolve a user alias to its concrete step; concrete steps pass through. */
export function resolveAlias(step) {
  if (step.provider !== undefined) return step;
  const concrete = ALIAS_MODELS[step.model.toLowerCase()];
  if (concrete === undefined) return step;
  const resolved = { provider: concrete.provider, model: concrete.model };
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
];
export function isRoleId(value) {
  return ROLE_IDS.includes(value);
}
/** Built-in roster roles the work preset upgrades to DeepSeek v4 Pro. */
const HARD_ROLES = new Set(["deep-frontend", "deep-backend", "debug-oracle"]);
/** The built-in roster roles, parsed once from repo `agents/*.md`. A missing
 *  or malformed file drops that role; `seedPersonalPreset` fills the gap. */
let repoDefsCache;
export function repoRosterDefs() {
  if (repoDefsCache !== undefined) return repoDefsCache;
  const dir = repoAgentsDir();
  const map = new Map();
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
function toolBaseList(tools) {
  if (tools === undefined) return [];
  if (Array.isArray(tools)) return tools;
  return tools["base"] ?? [];
}
/** Build a preset RoleConfig from a parsed `.md` def (resolving any aliases). */
function roleConfigFromDef(id, def) {
  const parsed = def.model !== undefined ? parseFallbackRef(def.model) : undefined;
  const model = parsed !== undefined ? resolveAlias(parsed) : { model: def.model ?? "" };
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
function fallbackRoleConfig(id) {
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
export function seedPersonalPreset() {
  const repo = repoRosterDefs();
  const roles = {};
  for (const id of ROLE_IDS) {
    const def = repo.get(id);
    roles[id] = def !== undefined ? roleConfigFromDef(id, def) : fallbackRoleConfig(id);
  }
  return { routing: "openrouter-last", roles };
}
/** Work preset: OpenRouter DeepSeek v4 Flash; v4 Pro for hard-tier roles. */
export function seedWorkPreset() {
  const personal = seedPersonalPreset();
  const roles = {};
  for (const id of ROLE_IDS) {
    const base = personal.roles[id];
    const model = {
      provider: "openrouter",
      model: base.hard ? "deepseek/deepseek-v4-pro" : "deepseek/deepseek-v4-flash",
    };
    if (base.model.effort !== undefined) model.effort = base.model.effort;
    roles[id] = { ...base, model, fallback: [] };
  }
  return { routing: "openrouter-direct", roles };
}
export function seedPrefs() {
  return {
    preset: "personal",
    presets: { personal: seedPersonalPreset(), work: seedWorkPreset() },
    confirmedModels: [],
  };
}
/** Path of the subagents config file (global sypi state). */
export function subagentsStatePath() {
  return join(getAgentDir(), "subagents.json");
}
function parseRoleConfig(value, seed) {
  if (typeof value !== "object" || value === null) return seed;
  const record = value;
  const config = { ...seed, fallback: [...seed.fallback] };
  if (typeof record["description"] === "string") config.description = record["description"];
  const model = validateFallbackStep(record["model"]);
  if (model !== undefined) config.model = model;
  if (Array.isArray(record["fallback"])) {
    config.fallback = record["fallback"]
      .map(validateFallbackStep)
      .filter((step) => step !== undefined);
  }
  if (Array.isArray(record["tools"])) {
    config.tools = record["tools"].filter((tool) => typeof tool === "string");
  }
  if (typeof record["hard"] === "boolean") config.hard = record["hard"];
  if (Array.isArray(record["customModels"])) {
    config.customModels = record["customModels"].filter((key) => typeof key === "string");
  }
  return config;
}
function parsePreset(value, seed) {
  if (typeof value !== "object" || value === null) return seed;
  const record = value;
  const routing =
    record["routing"] === "openrouter-direct" || record["routing"] === "openrouter-last"
      ? record["routing"]
      : seed.routing;
  const rolesRaw = record["roles"];
  const roles = {};
  for (const id of ROLE_IDS) {
    const raw = typeof rolesRaw === "object" && rolesRaw !== null ? rolesRaw[id] : undefined;
    roles[id] = parseRoleConfig(raw, seed.roles[id]);
  }
  return { routing, roles };
}
/** Narrow one profile's raw JSON into valid prefs (seeds fill the gaps). */
export function parsePrefs(value) {
  const seeded = seedPrefs();
  if (typeof value !== "object" || value === null) return seeded;
  const record = value;
  const presetsRaw = record["presets"];
  const presets = {};
  if (typeof presetsRaw === "object" && presetsRaw !== null) {
    for (const [name, raw] of Object.entries(presetsRaw)) {
      const seed = name === "work" ? seedWorkPreset() : seedPersonalPreset();
      presets[name] = parsePreset(raw, seed);
    }
  }
  presets["personal"] ??= seeded.presets["personal"];
  presets["work"] ??= seeded.presets["work"];
  const preset =
    typeof record["preset"] === "string" && presets[record["preset"]] !== undefined
      ? record["preset"]
      : "personal";
  const confirmedModels = Array.isArray(record["confirmedModels"])
    ? record["confirmedModels"].filter((key) => typeof key === "string")
    : [];
  return { preset, presets, confirmedModels };
}
/** Read one profile's subagents prefs (seeded defaults when unset). */
export function readPrefs(profile) {
  const prefs = parsePrefs(readStateFile()[profile]);
  const profileFile = readProfile(profile);
  const declared = profileFile?.subagentPreset;
  if (declared !== undefined && prefs.presets[declared] !== undefined) prefs.preset = declared;
  // Overlay per-role overrides on top of the store/.md base; silent here
  // (no ctx) — the session_start lint surfaces a bad override once.
  const block = profileFile === undefined ? undefined : profileFile["subagents"];
  if (block !== undefined) applyRoleOverrides(prefs, block);
  return prefs;
}
/** Update one profile's prefs read-modify-write under a lock; other profiles untouched. */
export function updatePrefs(profile, update) {
  let next = seedPrefs();
  updateStateFile((all) => {
    next = update(parsePrefs(all[profile]));
    return { ...all, [profile]: next };
  });
  return next;
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** Non-role keys reserved inside `profile.subagents` (never "unknown role"). */
const SUBAGENTS_RESERVED_KEYS = new Set(["widget"]);
/** Parse a `provider/model` key into its parts. Kept local to avoid a
 *  roster<->ui import cycle (ui imports this module). */
function parseModelRef(key) {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return undefined;
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}
/** The `subagents` block of a profile — an extra key the typed Profile
 *  doesn't declare (index read, matching the other folded config blocks). */
function subagentsProfileBlock(profile) {
  const parsed = readProfile(profile);
  if (parsed === undefined) return undefined;
  return parsed["subagents"];
}
/** Accept a `{ model?, effort? }` object, rejecting a present but malformed
 *  model/effort (readExtConfig then warns + defaults to no override). */
function roleOverrideCoercer(raw) {
  if (!isPlainObject(raw)) return undefined;
  const out = {};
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
function resolveOverridesFromBlock(block, cx) {
  const out = new Map();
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
  const defaults = {};
  const coercers = {};
  for (const id of ROLE_IDS) {
    defaults[id] = {};
    coercers[id] = roleOverrideCoercer;
  }
  const raw = readExtConfig(block, coercers, defaults, {
    ...(cx.onBadKey !== undefined ? { onBadKey: cx.onBadKey } : {}),
    scope: "subagents",
  });
  for (const id of ROLE_IDS) {
    const entry = raw[id];
    const resolved = {};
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
/** Default finished-row linger, tunable per profile via `subagents.widget.finishedTtlS`. */
export const WIDGET_FINISHED_TTL_MS = 60_000;
/** Defaults when the profile sets nothing. */
export const DEFAULT_WIDGET_PREFS = {
  finishedTtlMs: WIDGET_FINISHED_TTL_MS,
  holdFinished: false,
};
/** A bad value warns once via `onBadKey` and falls back to its default; an
 *  absent one defaults silently. */
export function readWidgetPrefs(profile, onBadKey) {
  const block = subagentsProfileBlock(profile);
  const widget = isPlainObject(block) ? block["widget"] : undefined;
  const raw = readExtConfig(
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
function applyRoleOverrides(prefs, block) {
  const overrides = resolveOverridesFromBlock(block, { auth: readAuthMap(), now: Date.now() });
  if (overrides.size === 0) return;
  const preset = prefs.presets[prefs.preset];
  if (preset === undefined) return;
  for (const [id, override] of overrides) {
    const model = { ...preset.roles[id].model };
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
export function setRoleOverride(profile, roleId, update) {
  const existing = readProfile(profile) ?? { name: profile };
  const record = { ...existing };
  const blockRaw = record["subagents"];
  const block = isPlainObject(blockRaw) ? { ...blockRaw } : {};
  const currentEntry = block[roleId];
  const current = {};
  if (isPlainObject(currentEntry)) {
    if (typeof currentEntry["model"] === "string") current.model = currentEntry["model"];
    const effort = currentEntry["effort"];
    if (typeof effort === "string" && isEffortLevel(effort)) current.effort = effort;
  }
  const next = update(current);
  if (next.model === undefined && next.effort === undefined) {
    Reflect.deleteProperty(block, roleId);
  } else {
    const entry = {};
    if (next.model !== undefined) entry["model"] = next.model;
    if (next.effort !== undefined) entry["effort"] = next.effort;
    block[roleId] = entry;
  }
  if (Object.keys(block).length === 0) delete record["subagents"];
  else record["subagents"] = block;
  writeProfile(record);
}
/** claude-fable-5 is API-only (~$10/$50 per 1M) — a spawn onto it needs an
 *  explicit one-time user ack. */
export function requiresCostConfirmation(modelRef) {
  const slash = modelRef.indexOf("/");
  const model = slash === -1 ? modelRef : modelRef.slice(slash + 1);
  return model === "claude-fable-5";
}
/** Has the user already cost-confirmed this `provider/model` for the profile? */
export function isModelConfirmed(profile, modelRef) {
  return readPrefs(profile).confirmedModels.includes(modelRef);
}
/** Persist the user's cost confirmation for a model (per profile). */
export function confirmModel(profile, modelRef) {
  updatePrefs(profile, (prefs) =>
    prefs.confirmedModels.includes(modelRef)
      ? prefs
      : { ...prefs, confirmedModels: [...prefs.confirmedModels, modelRef] },
  );
}
/** Routing policy of the active preset for this cwd's profile. */
export function activeRouting(cwd) {
  const prefs = readPrefs(activeProfile(cwd));
  return prefs.presets[prefs.preset]?.routing ?? "openrouter-last";
}
