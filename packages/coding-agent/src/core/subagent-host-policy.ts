/** Package-owned runtime policy for the subagent extension runtime. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";
import { readProfileDocument, resolveProfileName } from "./profile.ts";
import { readExtConfig, type ConfigCoercer } from "./profile-config.ts";
import {
  confirmSubagentModel,
  isSubagentModelConfirmed,
  readResolvedSubagentRosterPrefs,
  resolveSubagentRoleOverrides,
  seedSubagentRosterPrefs,
  SUBAGENT_HARD_ROLES,
  SUBAGENT_ROLE_IDS,
  type SubagentOverrideResolveOptions,
  type SubagentRoleOverride,
  type SubagentRoleOverrideRaw,
  type SubagentRoutingPolicy,
} from "./subagent-roster-preferences.ts";
import { getBundledRosterDir } from "./roster-inspection.ts";
import {
  readSubagentAuthMap,
  subagentProviderAuthed,
  subagentStepAvailability,
  subagentStepKey,
  walkSubagentFallback,
  type SubagentCooldownRegistry,
  type SubagentQuirkRegistry,
} from "./subagent-auth-policy.ts";
import type {
  SubagentAgentDef,
  SubagentAgentDefDiagnostic,
  SubagentAuthMap,
  SubagentEffortLevel,
  SubagentFallbackStep,
  SubagentRoleId,
} from "./subagent-facade.ts";
import type { AgentRecord } from "./subagent-manager.ts";
import { renderHandoff } from "./subagent-handoff.ts";

export const SUBAGENT_EFFORTS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly SubagentEffortLevel[];

export function isSubagentRole(value: string): value is SubagentRoleId {
  return (SUBAGENT_ROLE_IDS as readonly string[]).includes(value);
}

function effort(value: unknown): SubagentEffortLevel | undefined {
  return typeof value === "string" && (SUBAGENT_EFFORTS as readonly string[]).includes(value)
    ? (value as SubagentEffortLevel)
    : undefined;
}
function list(value: unknown): string[] | undefined {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : undefined;
  if (values === undefined) return undefined;
  const result = values.map((entry) => String(entry).trim()).filter((entry) => entry !== "");
  return result.length === 0 ? undefined : result;
}
function tools(value: unknown): SubagentAgentDef["tools"] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return list(value);
  const result: Record<string, string[]> = {};
  for (const [name, entries] of Object.entries(value)) {
    const resolved = list(entries);
    if (resolved !== undefined) result[name] = resolved;
  }
  return Object.keys(result).length === 0 ? undefined : result;
}
function fallback(value: unknown): SubagentFallbackStep | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  let raw = value.trim();
  const at = raw.lastIndexOf("@");
  const level = at > 0 ? effort(raw.slice(at + 1).trim()) : undefined;
  if (level !== undefined) raw = raw.slice(0, at).trim();
  const slash = raw.indexOf("/");
  if (raw === "" || slash === 0 || slash === raw.length - 1) return undefined;
  return {
    ...(slash < 0 ? {} : { provider: raw.slice(0, slash) }),
    model: slash < 0 ? raw : raw.slice(slash + 1),
    ...(level === undefined ? {} : { effort: level }),
  };
}

/** Parse one external roster document, dropping malformed optional fields. */
export function parseSubagentDefinition(text: string, fallbackName: string): SubagentAgentDef {
  const { frontmatter, body } = parseFrontmatter(text);
  const name =
    typeof frontmatter["name"] === "string" && frontmatter["name"] !== ""
      ? frontmatter["name"]
      : fallbackName;
  const definition: SubagentAgentDef = {
    name,
    description: typeof frontmatter["description"] === "string" ? frontmatter["description"] : "",
    prompt: body.trim(),
  };
  const declaredTools = tools(frontmatter["tools"]);
  const spawns = list(frontmatter["spawns"]);
  const model =
    typeof frontmatter["model"] === "string" && frontmatter["model"] !== ""
      ? frontmatter["model"]
      : undefined;
  const level = effort(frontmatter["effort"]);
  const chain = list(frontmatter["fallback"])
    ?.map(fallback)
    .filter((entry): entry is SubagentFallbackStep => entry !== undefined);
  if (declaredTools !== undefined) definition.tools = declaredTools;
  if (spawns !== undefined) definition.spawns = spawns;
  if (frontmatter["delegate"] === true || frontmatter["delegate"] === "true")
    definition.delegate = true;
  if (frontmatter["delegate"] === false || frontmatter["delegate"] === "false")
    definition.delegate = false;
  if (model !== undefined) definition.model = model;
  if (level !== undefined) definition.effort = level;
  if (chain !== undefined && chain.length > 0) definition.fallback = chain;
  return definition;
}

export function subagentRosterDir(agentDir = getAgentDir()): string {
  return join(agentDir, "subagents", "roster");
}
export function projectSubagentAgentsDir(cwd: string, trusted = false): string | undefined {
  return trusted ? join(cwd, ".sypi", "agents") : undefined;
}
export function loadSubagentDefinitions(dirs: readonly string[]): {
  readonly defs: Map<string, SubagentAgentDef>;
  readonly diagnostics: SubagentAgentDefDiagnostic[];
} {
  const defs = new Map<string, SubagentAgentDef>();
  const diagnostics: SubagentAgentDefDiagnostic[] = [];
  for (const directory of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch {
      continue;
    }
    for (const entry of entries.toSorted()) {
      if (!entry.endsWith(".md")) continue;
      const path = join(directory, entry);
      try {
        const definition = parseSubagentDefinition(readFileSync(path, "utf8"), entry.slice(0, -3));
        defs.set(definition.name, definition);
      } catch (error) {
        diagnostics.push({
          file: path,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return { defs, diagnostics };
}

function activeProfile(cwd: string, trusted: boolean): string {
  return resolveProfileName({ cwd, agentDir: getAgentDir(), projectTrusted: trusted });
}
function roleDefinitions(cwd: string, trusted: boolean): Map<string, SubagentAgentDef> {
  const profile = activeProfile(cwd, trusted);
  const prefs = readResolvedSubagentRosterPrefs(profile);
  const selected = prefs.presets[prefs.preset];
  const result = new Map<string, SubagentAgentDef>();
  if (selected === undefined) return result;
  for (const id of SUBAGENT_ROLE_IDS) {
    const role = selected.roles[id];
    const file = join(getBundledRosterDir(), `${id}.md`);
    let bundled: SubagentAgentDef | undefined;
    try {
      bundled = parseSubagentDefinition(readFileSync(file, "utf8"), id);
    } catch {
      bundled = undefined;
    }
    result.set(id, {
      name: id,
      description: role.description,
      tools: bundled?.tools ?? [...role.tools],
      model: stepRef(role.model),
      prompt: bundled?.prompt ?? "",
      ...(role.model.effort === undefined ? {} : { effort: role.model.effort }),
      ...(role.fallback.length === 0
        ? {}
        : { fallback: role.fallback.map((entry) => ({ ...entry })) }),
      ...(bundled?.spawns === undefined ? {} : { spawns: [...bundled.spawns] }),
      ...(bundled?.delegate === undefined ? {} : { delegate: bundled.delegate }),
    });
  }
  return result;
}
/** Built-ins, then global user definitions, then trusted project definitions. */
export function loadAllSubagentDefinitions(
  cwd: string,
  trusted = false,
): Map<string, SubagentAgentDef> {
  const merged = roleDefinitions(cwd, trusted);
  const project = projectSubagentAgentsDir(cwd, trusted);
  const loaded = loadSubagentDefinitions(
    project === undefined ? [subagentRosterDir()] : [subagentRosterDir(), project],
  );
  for (const [name, definition] of loaded.defs) {
    const base = merged.get(name);
    merged.set(
      name,
      base?.delegate === true && definition.delegate === undefined
        ? { ...definition, delegate: true }
        : definition,
    );
  }
  return merged;
}
/** Seed missing user roster files through the hash-sidecar lifecycle; existing
 *  user-edited bytes are never overwritten. */
export { seedSubagentRoster } from "./subagent-roster-seed.ts";

export {
  createSubagentCooldownRegistry,
  createSubagentQuirkRegistry,
  type SubagentCooldownRegistry,
  type SubagentQuirkRegistry,
} from "./subagent-auth-policy.ts";
function stepRef(step: SubagentFallbackStep): string {
  return step.provider === undefined ? step.model : `${step.provider}/${step.model}`;
}
function alias(step: SubagentFallbackStep): SubagentFallbackStep {
  const aliases: Readonly<Record<string, { readonly provider: string; readonly model: string }>> = {
    terra: { provider: "openai-codex", model: "gpt-5.6-terra" },
    sol: { provider: "openai-codex", model: "gpt-5.6-sol" },
    luna: { provider: "openai-codex", model: "gpt-5.6-luna" },
    "fable 5": { provider: "anthropic", model: "claude-fable-5" },
  };
  const value = step.provider === undefined ? aliases[step.model.toLowerCase()] : undefined;
  return value === undefined
    ? step
    : { ...value, ...(step.effort === undefined ? {} : { effort: step.effort }) };
}
function available(
  step: SubagentFallbackStep,
  auth: Record<string, unknown>,
  now: number,
  quirks?: SubagentQuirkRegistry,
  cooldowns?: SubagentCooldownRegistry,
): boolean {
  if (step.provider === undefined || quirks?.isEngineUnavailable(stepRef(step)) === true)
    return false;
  return (
    subagentProviderAuthed(step.provider, auth, now) &&
    cooldowns?.isCoolingDown(step.provider, now) !== true
  );
}
export interface ResolveSubagentDefinitionOptions {
  readonly auth: Record<string, unknown>;
  readonly routing: SubagentRoutingPolicy;
  readonly sessionProvider: string;
  readonly quirks?: SubagentQuirkRegistry;
  readonly cooldowns?: SubagentCooldownRegistry;
  readonly now?: number;
}
/** Resolve aliases and the authenticated fallback chain just before launch. */
export function resolveSubagentDefinition(
  definition: SubagentAgentDef,
  options: ResolveSubagentDefinitionOptions,
): SubagentAgentDef | string {
  const now = options.now ?? Date.now();
  const chain = [
    definition.model === undefined ? undefined : fallback(definition.model),
    ...(definition.fallback ?? []),
  ]
    .filter((entry): entry is SubagentFallbackStep => entry !== undefined)
    .map(alias);
  if (chain.length === 0) return definition;
  const ordered =
    options.routing === "openrouter-last"
      ? [
          ...chain.filter((step) => step.provider !== "openrouter"),
          ...chain.filter((step) => step.provider === "openrouter"),
        ]
      : chain;
  const choice = ordered.find((step) =>
    available(step, options.auth, now, options.quirks, options.cooldowns),
  );
  if (choice === undefined) return `no available provider for agent "${definition.name}"`;
  return {
    ...definition,
    model: stepRef(choice),
    ...(choice.effort === undefined ? {} : { effort: choice.effort }),
  };
}
export function activeSubagentRouting(cwd: string, trusted = false): SubagentRoutingPolicy {
  const prefs = readResolvedSubagentRosterPrefs(activeProfile(cwd, trusted));
  return prefs.presets[prefs.preset]?.routing ?? "openrouter-last";
}
export function requiresSubagentCostConfirmation(model: string): boolean {
  return model.split("/", 2).at(-1) === "claude-fable-5";
}
export function isSubagentModelCostConfirmed(profile: string, model: string): boolean {
  return isSubagentModelConfirmed(profile, model);
}
export function confirmSubagentModelCost(profile: string, model: string): void {
  confirmSubagentModel(profile, model);
}
export function validateSubagentRoleOverrides(
  profile: string,
  onBadKey: (message: string, key: string) => void,
): void {
  resolveSubagentRoleOverrides(profile, { auth: readSubagentAuthMap(), now: Date.now(), onBadKey });
}

export function subagentDefinitionSource(
  cwd: string,
  name: string,
  trusted = false,
): "built-in" | "user" | "project" {
  const project = projectSubagentAgentsDir(cwd, trusted);
  return project !== undefined && existsSync(join(project, `${name}.md`))
    ? "project"
    : isSubagentRole(name)
      ? "built-in"
      : "user";
}
export function subagentPersonaBlock(definition: SubagentAgentDef): string {
  return `<sypi-active-agent name="${definition.name}">\nYou are now acting as the "${definition.name}" agent for this session.\n${definition.prompt}\n</sypi-active-agent>`;
}
export const SUBAGENT_ASK_NO_PARENT =
  "UNRESOLVED — you have no parent to ask (you are the top-level agent). Do NOT guess: you are talking to the user directly, so put the clarifying question to them in your reply before proceeding (use whatever ask-the-user tool your host offers if one exists).";
export const SUBAGENT_ASK_TIMED_OUT =
  "UNRESOLVED — your parent did not answer in time. Do NOT guess or assume a default. Stop this ambiguous path and end your run with a `blocked` handoff naming the open question.";
export function subagentParentNotesText(notes: readonly string[]): string {
  return `MESSAGE FROM YOUR PARENT (mid-task update — adjust course accordingly):\n${notes.map((note) => `- ${note}`).join("\n")}`;
}
export function renderSubagentRecord(record: AgentRecord): string {
  return `${record.id}  ${record.name}  [${record.status}]  ${record.summary}`;
}
export function subagentSettledNotice(
  record: AgentRecord,
  outcome: { readonly ok: boolean; readonly result?: string },
): string {
  const first = outcome.result?.split("\n", 1)[0]?.trim() ?? "";
  const brief = first.length > 120 ? `${first.slice(0, 119)}…` : first;
  return `${record.id} (${record.name}) ${outcome.ok ? "done" : "failed"}${brief === "" ? "" : ` — ${brief}`}`;
}
export function subagentSettledNoticesBlock(notices: readonly string[]): string {
  return `<sypi-subagents-settled>\nBackground subagents settled since your last turn:\n${notices.join("\n")}\nFetch a full result with the agent tool (op:status <id>); op:merge <id> lands an isolated worktree.\n</sypi-subagents-settled>`;
}
export function subagentStatusText(record: AgentRecord): string {
  if ((record.status === "done" || record.status === "failed") && record.handoff !== undefined)
    return `${renderSubagentRecord(record)}\n--- handoff ---\n${renderHandoff(record.handoff, record.isolated === true ? record.worktree : undefined)}`;
  if ((record.status === "done" || record.status === "failed") && record.result !== undefined)
    return `${renderSubagentRecord(record)}\n--- result ---\n${record.result}`;
  const tail = (record.tail ?? []).slice(-8);
  return tail.length === 0
    ? renderSubagentRecord(record)
    : `${renderSubagentRecord(record)}\n${tail.join("\n")}`;
}
export const SUBAGENT_WAIT_TIMEOUT_MS = 600_000;
export async function waitForSubagentSettle(
  manager: {
    readonly waitFor: (id: string) => Promise<AgentRecord | undefined>;
    readonly status: (id: string) => AgentRecord | undefined;
  },
  id: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<AgentRecord | undefined> {
  return await new Promise<AgentRecord | undefined>((resolve, reject) => {
    // Every settling path clears the timer and drops the abort listener; the
    // signal is long-lived, so anything left behind accumulates per wait.
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve(manager.status(id));
    }, timeoutMs);
    timer.unref?.();
    const abort = (): void => {
      clearTimeout(timer);
      reject(new Error("Operation aborted"));
    };
    if (signal?.aborted === true) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    void manager.waitFor(id).then(
      (record) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(record);
        return undefined;
      },
      (error: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
export function noteSubagentExhaustion(
  registry: SubagentCooldownRegistry,
  definition: SubagentAgentDef,
  outcome: { readonly ok: boolean; readonly result?: string },
): string | undefined {
  const slash = definition.model?.indexOf("/") ?? -1;
  if (
    outcome.ok ||
    outcome.result === undefined ||
    !/(429|rate limit|quota|exhausted|insufficient)/iu.test(outcome.result) ||
    slash <= 0 ||
    definition.model === undefined
  )
    return undefined;
  const provider = definition.model.slice(0, slash);
  registry.noteExhausted(provider);
  return provider;
}

// ── reviewer rule, spawn resolution, bundled roster defs (roster routing) ──

export function isSubagentEffortLevel(value: string): value is SubagentEffortLevel {
  return (SUBAGENT_EFFORTS as readonly string[]).includes(value);
}

/** Vendor family of a SyPi provider (openai-codex is still OpenAI). */
export function vendorOf(provider: string): string {
  return provider === "openai-codex" ? "openai" : provider;
}

/** Clamp + assert the reviewer invariants; throws on a same-vendor pick. */
export function enforceReviewerRule(
  step: SubagentFallbackStep,
  sessionProvider: string,
): SubagentFallbackStep {
  if (step.provider !== undefined && vendorOf(step.provider) === vendorOf(sessionProvider)) {
    throw new Error(
      `reviewer must be cross-vendor: ${step.provider} reviews ${sessionProvider} output`,
    );
  }
  if (step.effort === "max") return { ...step, effort: "high" };
  return step;
}

/** The reviewer rule: cross-vendor always — Sonnet 5 reviews GPT/Grok
 *  output, Sol reviews Claude output — never same-vendor, never `max` effort. */
export function pickReviewer(sessionProvider: string): SubagentFallbackStep {
  const step: SubagentFallbackStep =
    vendorOf(sessionProvider) === "anthropic"
      ? alias({ model: "Sol", effort: "high" })
      : { provider: "anthropic", model: "claude-sonnet-5", effort: "high" };
  return enforceReviewerRule(step, sessionProvider);
}

/** With only a Claude sub authed, roster roles collapse to Claude models.
 *  Reviewer is deliberately absent — cross-vendor is non-negotiable. */
export const CLAUDE_COLLAPSE: Readonly<Partial<Record<SubagentRoleId, string>>> = {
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

/** The final resort when a def's whole fallback chain is exhausted with
 *  nothing authed. Excludes the reviewer — its invariant outranks never-failing. */
export function openrouterBackstop(def: SubagentAgentDef): SubagentFallbackStep | undefined {
  if (def.name === "reviewer") return undefined;
  const hard = isSubagentRole(def.name) && SUBAGENT_HARD_ROLES.has(def.name);
  const step: SubagentFallbackStep = {
    provider: "openrouter",
    model: hard ? "deepseek/deepseek-v4-pro" : "deepseek/deepseek-v4-flash",
  };
  if (def.effort !== undefined) step.effort = def.effort;
  return step;
}

export interface SubagentResolveSpawnOptions {
  readonly auth: SubagentAuthMap;
  readonly routing: SubagentRoutingPolicy;
  /** Provider of the model running THIS session (drives the reviewer rule). */
  readonly sessionProvider: string;
  readonly quirks?: SubagentQuirkRegistry;
  /** Runtime-exhaustion registry: cooling-down providers are skipped. */
  readonly cooldowns?: SubagentCooldownRegistry;
  readonly now?: number;
}

/** Resolve a def's model at spawn time: resolve aliases, apply the reviewer
 *  rule, walk primary → fallback. Returns an error string when nothing is available. */
export function resolveSpawnDef(
  def: SubagentAgentDef,
  options: SubagentResolveSpawnOptions,
): SubagentAgentDef | string {
  const now = options.now ?? Date.now();
  const chain: SubagentFallbackStep[] = [];
  if (def.model !== undefined) {
    const parsed = fallback(def.model);
    if (parsed !== undefined) {
      const step = alias(parsed);
      if (step.effort === undefined && def.effort !== undefined) step.effort = def.effort;
      chain.push(step);
    }
  }
  for (const raw of def.fallback ?? []) chain.push(alias(raw));
  let steps = chain.filter((step) => step.provider !== undefined);
  if (def.name === "reviewer") {
    // A provider-less reviewer def must never bypass the cross-vendor gate.
    // The configured chain keeps only cross-vendor steps (max clamped to
    // high) and outranks pickReviewer, which is the final fallback.
    const configured = steps
      .filter(
        (step) =>
          step.provider !== undefined &&
          vendorOf(step.provider) !== vendorOf(options.sessionProvider),
      )
      .map((step) =>
        step.effort === "max" ? { ...step, effort: "high" as SubagentEffortLevel } : step,
      );
    const seen = new Set<string>();
    steps = [...configured, pickReviewer(options.sessionProvider)].filter((step) => {
      const key = subagentStepKey(step);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } else if (steps.length === 0) {
    return def;
  }
  const walked = walkSubagentFallback(steps, {
    auth: options.auth,
    routing: options.routing,
    now,
    ...(options.quirks !== undefined ? { quirks: options.quirks } : {}),
    ...(options.cooldowns !== undefined ? { cooldowns: options.cooldowns } : {}),
  });
  let chosen = walked?.step;
  if (chosen === undefined) {
    // Chain exhausted — collapse roster roles onto the Claude sub if authed.
    const collapse = isSubagentRole(def.name) ? CLAUDE_COLLAPSE[def.name] : undefined;
    if (collapse !== undefined) {
      const step: SubagentFallbackStep = { provider: "anthropic", model: collapse };
      if (def.effort !== undefined) step.effort = def.effort;
      if (
        subagentStepAvailability(step, options.auth, now, options.quirks, options.cooldowns) ===
        "authed"
      )
        chosen = step;
    }
  }
  if (chosen === undefined) {
    // Preset-level OpenRouter backstop: a work machine with ONLY
    // OpenRouter authed must still spawn rather than die "not-authed".
    const backstop = openrouterBackstop(def);
    if (
      backstop !== undefined &&
      subagentStepAvailability(backstop, options.auth, now, options.quirks, options.cooldowns) ===
        "authed"
    ) {
      chosen = backstop;
    }
  }
  if (chosen === undefined) {
    // Truly nothing authed (OpenRouter included) — the original error stands.
    const reasons = steps
      .map(
        (step) =>
          `${subagentStepKey(step)}: ${subagentStepAvailability(step, options.auth, now, options.quirks, options.cooldowns)}`,
      )
      .join(", ");
    return `no available provider for agent "${def.name}" — ${reasons}`;
  }
  const resolved: SubagentAgentDef = { ...def, model: stepRef(chosen) };
  if (chosen.effort !== undefined) resolved.effort = chosen.effort;
  else delete resolved.effort;
  return resolved;
}

/** The built-in roster roles, parsed once from the bundled `agents/*.md`. A
 *  missing or malformed file drops that role; the seeded presets fill the gap. */
let repoDefsCache: Map<SubagentRoleId, SubagentAgentDef> | undefined;
function repoBundledDefs(): Map<SubagentRoleId, SubagentAgentDef> {
  if (repoDefsCache !== undefined) return repoDefsCache;
  const dir = getBundledRosterDir();
  const map = new Map<SubagentRoleId, SubagentAgentDef>();
  for (const id of SUBAGENT_ROLE_IDS) {
    try {
      map.set(id, parseSubagentDefinition(readFileSync(join(dir, `${id}.md`), "utf8"), id));
    } catch {
      // missing/malformed repo file — role falls back to a safe default below
    }
  }
  repoDefsCache = map;
  return map;
}

/** The active preset's roles as built-in agent defs; prompts come from the
 * bundled `agents/*.md` bodies (the source of truth). */
export function subagentRosterDefs(cwd?: string, trusted = false): Map<string, SubagentAgentDef> {
  const prefs = readResolvedSubagentRosterPrefs(
    resolveProfileName({
      cwd: cwd ?? process.cwd(),
      agentDir: getAgentDir(),
      projectTrusted: trusted,
    }),
  );
  const preset = prefs.presets[prefs.preset] ?? seedSubagentRosterPrefs().presets["personal"];
  if (preset === undefined) return new Map<string, SubagentAgentDef>();
  const repo = repoBundledDefs();
  const defs = new Map<string, SubagentAgentDef>();
  for (const id of SUBAGENT_ROLE_IDS) {
    const config = preset.roles[id];
    const repoDef = repo.get(id);
    const def: SubagentAgentDef = {
      name: id,
      description: config.description,
      tools: [...config.tools],
      model: stepRef(config.model),
      prompt: repoDef?.prompt ?? "",
    };
    if (config.model.effort !== undefined) def.effort = config.model.effort;
    if (config.fallback.length > 0) def.fallback = config.fallback.map((step) => ({ ...step }));
    // `spawns` and `delegate` are structural, so they stay sourced from the
    // bundled `.md`, not the per-profile store.
    if (repoDef?.spawns !== undefined && repoDef.spawns.length > 0) {
      def.spawns = [...repoDef.spawns];
    }
    if (repoDef?.delegate === true) def.delegate = true;
    // A per-profile tools MAP is structural too — the store only holds a
    // flat list (its `base`) — so the full shape comes from the bundled `.md`.
    if (repoDef?.tools !== undefined && !Array.isArray(repoDef.tools)) {
      def.tools = { ...repoDef.tools };
    }
    defs.set(id, def);
  }
  return defs;
}

// Per-role model/effort overrides folded into `profile.subagents`: a block
// maps a role id to `{ model?, effort? }`, layered on top of the role's
// bundled `.md` default. A bad override (unknown role key, unavailable
// model) never crashes — it warns once via onBadKey and falls back.

/** Non-role keys reserved inside `profile.subagents` (never "unknown role"). */
const SUBAGENTS_RESERVED_KEYS: ReadonlySet<string> = new Set(["widget"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse a `provider/model` key into its parts. Kept local to avoid a
 *  roster<->ui import cycle (ui imports this module). */
function parseModelRef(key: string): { provider: string; model: string } | undefined {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return undefined;
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}

/** The `subagents` block of a profile — an extra key the typed profile
 *  doesn't declare (index read, matching the other folded config blocks). */
function subagentsProfileBlock(profile: string): unknown {
  const parsed = readProfileDocument(getAgentDir(), profile);
  if (parsed === undefined) return undefined;
  return parsed["subagents"];
}

/** Accept a `{ model?, effort? }` object, rejecting a present but malformed
 *  model/effort (readExtConfig then warns + defaults to no override). */
function roleOverrideCoercer(raw: unknown): SubagentRoleOverrideRaw | undefined {
  if (!isPlainObject(raw)) return undefined;
  const model = raw["model"];
  if (model !== undefined && (typeof model !== "string" || parseModelRef(model) === undefined))
    return undefined;
  const effortValue = raw["effort"];
  if (
    effortValue !== undefined &&
    (typeof effortValue !== "string" || !isSubagentEffortLevel(effortValue))
  )
    return undefined;
  return {
    ...(model === undefined ? {} : { model }),
    ...(effortValue === undefined ? {} : { effort: effortValue }),
  };
}

/** Resolve the per-role overrides from an already-read `subagents` block. */
function resolveOverridesFromBlock(
  block: unknown,
  cx: SubagentOverrideResolveOptions,
): Map<SubagentRoleId, SubagentRoleOverride> {
  const out = new Map<SubagentRoleId, SubagentRoleOverride>();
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
    if (!isSubagentRole(key) && !SUBAGENTS_RESERVED_KEYS.has(key)) {
      cx.onBadKey?.(`profile setting "subagents.${key}" names an unknown role — ignored`, key);
    }
  }
  const defaults = {} as Record<SubagentRoleId, SubagentRoleOverrideRaw>;
  const coercers = {} as Record<SubagentRoleId, ConfigCoercer<SubagentRoleOverrideRaw>>;
  for (const id of SUBAGENT_ROLE_IDS) {
    defaults[id] = {};
    coercers[id] = roleOverrideCoercer;
  }
  const raw = readExtConfig<Record<SubagentRoleId, SubagentRoleOverrideRaw>>(
    block,
    coercers,
    defaults,
    {
      ...(cx.onBadKey !== undefined ? { onBadKey: cx.onBadKey } : {}),
      scope: "subagents",
    },
  );
  for (const id of SUBAGENT_ROLE_IDS) {
    const entry = raw[id];
    let modelStep: { provider: string; model: string } | undefined;
    let modelAuthed = false;
    if (entry.model !== undefined) {
      modelStep = parseModelRef(entry.model);
      modelAuthed =
        modelStep !== undefined &&
        subagentStepAvailability(modelStep, cx.auth, cx.now) === "authed";
      if (!modelAuthed) {
        cx.onBadKey?.(
          `profile setting "subagents.${id}" names an unavailable model "${entry.model}" — using the role default`,
          id,
        );
      }
    }
    const resolved: SubagentRoleOverride = {
      ...(modelStep !== undefined && modelAuthed ? { model: modelStep } : {}),
      ...(entry.effort === undefined ? {} : { effort: entry.effort }),
    };
    if (resolved.model !== undefined || resolved.effort !== undefined) out.set(id, resolved);
  }
  return out;
}

/** Dead-role keys and unavailable/deauthed models warn via `onBadKey` and
 *  fall back to the role's `.md` default. */
export function resolveRoleOverrides(
  profile: string,
  cx: SubagentOverrideResolveOptions,
): Map<SubagentRoleId, SubagentRoleOverride> {
  return resolveOverridesFromBlock(subagentsProfileBlock(profile), cx);
}
