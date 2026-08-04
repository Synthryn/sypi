/** Package-owned subagent roster preferences and profile overrides. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import { readAtomicStateObject, updateAtomicStateObject } from "./atomic-state.ts";
import { readProfileDocument, writeProfileDocument } from "./profile.ts";
import { readSubagentAuthMap, subagentProviderAuthed } from "./subagent-auth-policy.ts";
import { getBundledRosterDir } from "./roster-inspection.ts";
import type {
  SubagentAuthMap,
  SubagentEffortLevel,
  SubagentFallbackStep,
  SubagentRoleConfig,
  SubagentRoleId,
} from "./subagent-facade.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";

export const SUBAGENT_ROLE_IDS = [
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
] as const satisfies readonly SubagentRoleId[];

export type SubagentRoutingPolicy = "openrouter-last" | "openrouter-direct";
export interface SubagentRosterPreset {
  readonly routing: SubagentRoutingPolicy;
  readonly roles: Readonly<Record<SubagentRoleId, SubagentRoleConfig>>;
}
export interface SubagentRosterPrefs {
  readonly preset: string;
  readonly presets: Readonly<Record<string, SubagentRosterPreset>>;
  readonly confirmedModels: readonly string[];
}
export interface SubagentRoleOverride {
  readonly model?: { readonly provider: string; readonly model: string };
  readonly effort?: SubagentEffortLevel;
}
export type SubagentRoleOverrideRaw = {
  readonly model?: string;
  readonly effort?: SubagentEffortLevel;
};
export interface SubagentOverrideResolveOptions {
  readonly auth: SubagentAuthMap;
  readonly now: number;
  readonly onBadKey?: (message: string, key: string) => void;
}

const EFFORT_LEVELS: readonly SubagentEffortLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
const HARD_ROLES = new Set<SubagentRoleId>(["deep-frontend", "deep-backend", "debug-oracle"]);
/** Hard-tier roster roles — the work preset upgrades these to DeepSeek v4 Pro. */
export const SUBAGENT_HARD_ROLES: ReadonlySet<SubagentRoleId> = HARD_ROLES;
const RESERVED_SUBAGENT_KEYS = new Set(["widget"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isEffort(value: unknown): value is SubagentEffortLevel {
  return typeof value === "string" && EFFORT_LEVELS.includes(value as SubagentEffortLevel);
}
function modelRef(
  value: string,
): { readonly provider: string; readonly model: string } | undefined {
  const slash = value.indexOf("/");
  return slash <= 0 || slash === value.length - 1
    ? undefined
    : { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}
function step(value: unknown): SubagentFallbackStep | undefined {
  if (!isRecord(value) || typeof value["model"] !== "string" || value["model"] === "")
    return undefined;
  if (value["provider"] !== undefined && typeof value["provider"] !== "string") return undefined;
  if (value["effort"] !== undefined && !isEffort(value["effort"])) return undefined;
  return {
    model: value["model"],
    ...(typeof value["provider"] === "string" ? { provider: value["provider"] } : {}),
    ...(isEffort(value["effort"]) ? { effort: value["effort"] } : {}),
  };
}
function parseStepRef(value: unknown): SubagentFallbackStep | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const raw = value.trim();
  const at = raw.lastIndexOf("@");
  const effortText = at > 0 ? raw.slice(at + 1) : undefined;
  const effort = effortText !== undefined && isEffort(effortText) ? effortText : undefined;
  const candidate = effort === undefined ? raw : raw.slice(0, at);
  const ref = modelRef(candidate);
  return ref === undefined
    ? { model: candidate, ...(effort === undefined ? {} : { effort }) }
    : { ...ref, ...(effort === undefined ? {} : { effort }) };
}
function list(value: unknown): string[] {
  if (Array.isArray(value))
    return value.filter((entry): entry is string => typeof entry === "string");
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}
function baseTools(value: unknown): string[] {
  return isRecord(value) ? list(value["base"]) : list(value);
}
function fallbackRole(id: SubagentRoleId): SubagentRoleConfig {
  return {
    description: "",
    model: { provider: "anthropic", model: "claude-sonnet-5" },
    fallback: [],
    tools: ["read"],
    hard: HARD_ROLES.has(id),
    customModels: [],
  };
}
function roleFromBundled(id: SubagentRoleId): SubagentRoleConfig {
  try {
    const { frontmatter } = parseFrontmatter(
      readFileSync(join(getBundledRosterDir(), `${id}.md`), "utf8"),
    );
    const primary = parseStepRef(frontmatter["model"]);
    const effort = isEffort(frontmatter["effort"]) ? frontmatter["effort"] : undefined;
    const model = primary ?? { model: "" };
    return {
      description: typeof frontmatter["description"] === "string" ? frontmatter["description"] : "",
      model: {
        ...model,
        ...(model.effort === undefined && effort !== undefined ? { effort } : {}),
      },
      fallback: list(frontmatter["fallback"])
        .map(parseStepRef)
        .filter((value): value is SubagentFallbackStep => value !== undefined),
      tools: baseTools(frontmatter["tools"]),
      hard: HARD_ROLES.has(id),
      customModels: [],
    };
  } catch {
    return fallbackRole(id);
  }
}
function personalPreset(): SubagentRosterPreset {
  const roles = {} as Record<SubagentRoleId, SubagentRoleConfig>;
  for (const id of SUBAGENT_ROLE_IDS) roles[id] = roleFromBundled(id);
  return { routing: "openrouter-last", roles };
}
function workPreset(): SubagentRosterPreset {
  const personal = personalPreset();
  const roles = {} as Record<SubagentRoleId, SubagentRoleConfig>;
  for (const id of SUBAGENT_ROLE_IDS) {
    const base = personal.roles[id];
    roles[id] = {
      ...base,
      model: {
        provider: "openrouter",
        model: base.hard ? "deepseek/deepseek-v4-pro" : "deepseek/deepseek-v4-flash",
        ...(base.model.effort === undefined ? {} : { effort: base.model.effort }),
      },
      fallback: [],
    };
  }
  return { routing: "openrouter-direct", roles };
}
export function seedSubagentRosterPrefs(): SubagentRosterPrefs {
  return {
    preset: "personal",
    presets: { personal: personalPreset(), work: workPreset() },
    confirmedModels: [],
  };
}
function parseRole(value: unknown, seed: SubagentRoleConfig): SubagentRoleConfig {
  if (!isRecord(value)) return seed;
  const model = step(value["model"]);
  return {
    description: typeof value["description"] === "string" ? value["description"] : seed.description,
    model: model ?? seed.model,
    fallback: Array.isArray(value["fallback"])
      ? value["fallback"]
          .map(step)
          .filter((entry): entry is SubagentFallbackStep => entry !== undefined)
      : [...seed.fallback],
    tools: Array.isArray(value["tools"])
      ? value["tools"].filter((entry): entry is string => typeof entry === "string")
      : [...seed.tools],
    hard: typeof value["hard"] === "boolean" ? value["hard"] : seed.hard,
    customModels: Array.isArray(value["customModels"])
      ? value["customModels"].filter((entry): entry is string => typeof entry === "string")
      : [],
  };
}
function parsePreset(value: unknown, seed: SubagentRosterPreset): SubagentRosterPreset {
  if (!isRecord(value)) return seed;
  const rawRoles = isRecord(value["roles"]) ? value["roles"] : {};
  const roles = {} as Record<SubagentRoleId, SubagentRoleConfig>;
  for (const id of SUBAGENT_ROLE_IDS) roles[id] = parseRole(rawRoles[id], seed.roles[id]);
  return {
    routing:
      value["routing"] === "openrouter-direct" || value["routing"] === "openrouter-last"
        ? value["routing"]
        : seed.routing,
    roles,
  };
}
/** Narrow an untrusted state entry and refill every omitted default. */
export function parseSubagentRosterPrefs(value: unknown): SubagentRosterPrefs {
  const seeded = seedSubagentRosterPrefs();
  if (!isRecord(value)) return seeded;
  const rawPresets = isRecord(value["presets"]) ? value["presets"] : {};
  const presets: Record<string, SubagentRosterPreset> = {};
  for (const [name, raw] of Object.entries(rawPresets))
    presets[name] = parsePreset(raw, name === "work" ? workPreset() : personalPreset());
  presets["personal"] ??= personalPreset();
  presets["work"] ??= workPreset();
  const preset =
    typeof value["preset"] === "string" && presets[value["preset"]] !== undefined
      ? value["preset"]
      : "personal";
  return {
    preset,
    presets,
    confirmedModels: Array.isArray(value["confirmedModels"])
      ? value["confirmedModels"].filter((entry): entry is string => typeof entry === "string")
      : [],
  };
}
function statePath(agentDir: string): string {
  return join(agentDir, "subagents.json");
}
export function readSubagentRosterPrefs(
  profile: string,
  agentDir = getAgentDir(),
): SubagentRosterPrefs {
  const all = readAtomicStateObject(statePath(agentDir)) ?? {};
  const prefs = parseSubagentRosterPrefs(all[profile]);
  const profileBody = readProfileDocument(agentDir, profile);
  const declared = profileBody?.["subagentPreset"];
  if (typeof declared === "string" && prefs.presets[declared] !== undefined)
    return { ...prefs, preset: declared };
  return prefs;
}
export function updateSubagentRosterPrefs(
  profile: string,
  update: (current: SubagentRosterPrefs) => SubagentRosterPrefs,
  agentDir = getAgentDir(),
): SubagentRosterPrefs {
  let next = seedSubagentRosterPrefs();
  updateAtomicStateObject(statePath(agentDir), (all) => {
    const current = all ?? {};
    next = update(parseSubagentRosterPrefs(current[profile]));
    return { ...current, [profile]: next };
  });
  return next;
}
function rawOverride(value: unknown): SubagentRoleOverrideRaw {
  if (!isRecord(value)) return {};
  return {
    ...(typeof value["model"] === "string" && modelRef(value["model"]) !== undefined
      ? { model: value["model"] }
      : {}),
    ...(isEffort(value["effort"]) ? { effort: value["effort"] } : {}),
  };
}
/** Atomically rewrite one profile's subagent role override without touching unrelated fields. */
export function setSubagentRoleOverride(
  profile: string,
  role: SubagentRoleId,
  update: (current: SubagentRoleOverrideRaw) => SubagentRoleOverrideRaw,
  agentDir = getAgentDir(),
): void {
  const current = readProfileDocument(agentDir, profile) ?? {};
  const body: Record<string, unknown> = { ...current };
  const block = isRecord(body["subagents"]) ? { ...body["subagents"] } : {};
  const next = update(rawOverride(block[role]));
  if (next.model === undefined && next.effort === undefined) delete block[role];
  else
    block[role] = {
      ...(next.model === undefined ? {} : { model: next.model }),
      ...(next.effort === undefined ? {} : { effort: next.effort }),
    };
  if (Object.keys(block).length === 0) delete body["subagents"];
  else body["subagents"] = block;
  writeProfileDocument(agentDir, profile, body);
}
export function resolveSubagentRoleOverrides(
  profile: string,
  options: SubagentOverrideResolveOptions,
  agentDir = getAgentDir(),
): ReadonlyMap<SubagentRoleId, SubagentRoleOverride> {
  const result = new Map<SubagentRoleId, SubagentRoleOverride>();
  const block = readProfileDocument(agentDir, profile)?.["subagents"];
  if (block === undefined) return result;
  if (!isRecord(block)) {
    options.onBadKey?.(
      'profile setting "subagents" is invalid (expected an object) — ignored',
      "subagents",
    );
    return result;
  }
  for (const key of Object.keys(block))
    if (!(SUBAGENT_ROLE_IDS as readonly string[]).includes(key) && !RESERVED_SUBAGENT_KEYS.has(key))
      options.onBadKey?.(`profile setting "subagents.${key}" names an unknown role — ignored`, key);
  for (const role of SUBAGENT_ROLE_IDS) {
    const raw = rawOverride(block[role]);
    const model = raw.model === undefined ? undefined : modelRef(raw.model);
    if (
      raw.model !== undefined &&
      (model === undefined || !subagentProviderAuthed(model.provider, options.auth, options.now))
    ) {
      options.onBadKey?.(
        `profile setting "subagents.${role}" names an unavailable model "${raw.model}" — using the role default`,
        role,
      );
    }
    const resolved = {
      ...(model !== undefined && subagentProviderAuthed(model.provider, options.auth, options.now)
        ? { model }
        : {}),
      ...(raw.effort === undefined ? {} : { effort: raw.effort }),
    };
    if (resolved.model !== undefined || resolved.effort !== undefined) result.set(role, resolved);
  }
  return result;
}
export function readResolvedSubagentRosterPrefs(
  profile: string,
  agentDir = getAgentDir(),
  auth = readSubagentAuthMap(),
  now = Date.now(),
): SubagentRosterPrefs {
  const prefs = readSubagentRosterPrefs(profile, agentDir);
  const preset = prefs.presets[prefs.preset];
  if (preset === undefined) return prefs;
  const overrides = resolveSubagentRoleOverrides(profile, { auth, now }, agentDir);
  if (overrides.size === 0) return prefs;
  const roles = { ...preset.roles } as Record<SubagentRoleId, SubagentRoleConfig>;
  for (const [role, override] of overrides)
    roles[role] = {
      ...roles[role],
      model: {
        ...roles[role].model,
        ...override.model,
        ...(override.effort === undefined ? {} : { effort: override.effort }),
      },
    };
  return { ...prefs, presets: { ...prefs.presets, [prefs.preset]: { ...preset, roles } } };
}
export function confirmSubagentModel(
  profile: string,
  model: string,
  agentDir = getAgentDir(),
): void {
  updateSubagentRosterPrefs(
    profile,
    (prefs) =>
      prefs.confirmedModels.includes(model)
        ? prefs
        : { ...prefs, confirmedModels: [...prefs.confirmedModels, model] },
    agentDir,
  );
}
export function isSubagentModelConfirmed(
  profile: string,
  model: string,
  agentDir = getAgentDir(),
): boolean {
  return readSubagentRosterPrefs(profile, agentDir).confirmedModels.includes(model);
}
