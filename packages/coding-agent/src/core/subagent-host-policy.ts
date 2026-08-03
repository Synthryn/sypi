/** Package-owned runtime policy for the subagent extension runtime. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";
import { resolveProfileName } from "./profile.ts";
import {
  confirmSubagentModel,
  isSubagentModelConfirmed,
  readResolvedSubagentRosterPrefs,
  resolveSubagentRoleOverrides,
  SUBAGENT_ROLE_IDS,
  type SubagentRoutingPolicy,
} from "./subagent-roster-preferences.ts";
import { getBundledRosterDir } from "./roster-inspection.ts";
import {
  readSubagentAuthMap,
  subagentProviderAuthed,
  type SubagentCooldownRegistry,
  type SubagentQuirkRegistry,
} from "./subagent-auth-policy.ts";
import type {
  SubagentAgentDef,
  SubagentAgentDefDiagnostic,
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
/** Seed missing user roster files; existing bytes are never overwritten. */
export function seedSubagentRoster(agentDir = getAgentDir()): string[] {
  const target = subagentRosterDir(agentDir);
  try {
    mkdirSync(target, { recursive: true, mode: 0o700 });
  } catch {
    return ["subagents: could not create roster directory"];
  }
  const notices: string[] = [];
  for (const role of SUBAGENT_ROLE_IDS) {
    const destination = join(target, `${role}.md`);
    if (existsSync(destination)) continue;
    try {
      writeFileSync(destination, readFileSync(join(getBundledRosterDir(), `${role}.md`), "utf8"), {
        mode: 0o600,
      });
    } catch {
      notices.push(`subagents: could not seed ${role}.md`);
    }
  }
  return notices;
}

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
    const timer = setTimeout(() => resolve(manager.status(id)), timeoutMs);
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
    void manager.waitFor(id).then((record) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(record);
      return undefined;
    }, reject);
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
