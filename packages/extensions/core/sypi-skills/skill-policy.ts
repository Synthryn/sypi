/**
 * sypi-skills/policy — gate, trust, and prompt-isolation policy.
 *
 * This is the single policy boundary between the host's skill machinery and
 * the two SyPi skill roots. It owns legacy migration, profile precedence, and
 * the checks that keep non-SyPi skill content out of model-visible prompts.
 */
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join, sep } from "node:path";
import {
  formatSkillsForPrompt,
  getAgentDir,
  loadSkillsFromDir,
  parseToggleGate,
  projectOverrideDir,
  SettingsManager,
  type ExtensionContext,
  type ToggleGate,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { SypiSkill } from "./install.ts";

// ── pure gate helpers (host `skills` blocks share the ToggleGate shape) ──
// These take an explicit gate value so callers can share one resolved gate.

/** Does a gate allow a name? Default (no gate / empty gate): yes. */
export function gateAllows(gate: ToggleGate | undefined, name: string): boolean {
  if (gate === undefined) return true;
  if (gate.enabled !== undefined) return gate.enabled.includes(name);
  if (gate.disabled !== undefined) return !gate.disabled.includes(name);
  return true;
}

/** Return a gate with `name` explicitly on/off, preserving the gate's mode. */
export function setGateEntry(
  gate: ToggleGate | undefined,
  name: string,
  enabled: boolean,
): ToggleGate {
  if (gate?.enabled !== undefined) {
    const next = enabled
      ? [...new Set([...gate.enabled, name])].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      : gate.enabled.filter((entry) => entry !== name);
    return { ...gate, enabled: next };
  }
  const disabled = new Set(gate?.disabled ?? []);
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  return { ...gate, disabled: [...disabled].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
}

/** LEGACY per-skill disable list, persisted in sypi global state. */
function togglePath(): string {
  return join(getAgentDir(), "skills.json");
}

function readDisabled(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(togglePath(), "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const disabled = (parsed as { disabled?: unknown }).disabled;
      if (Array.isArray(disabled)) {
        return new Set(disabled.filter((name): name is string => typeof name === "string"));
      }
    }
  } catch {
    // missing or corrupt toggle file — nothing disabled
  }
  return new Set();
}

/** Marks the legacy list reconciled: renamed, never deleted outright. */
function migratedTogglePath(): string {
  return `${togglePath()}.migrated`;
}

/**
 * One-time, no-clobber migration off the legacy global skills.json: folds it
 * into the active profile's `skills` block on first read, then renames the
 * legacy file so it's never consulted again — an already-present block is
 * untouched.
 */
function migrateLegacyToggle(ctx: ExtensionContext): void {
  const disabled = [...readDisabled()].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  ctx.updateScopedSettings("skills", (current) => current ?? { disabled });
  try {
    renameSync(togglePath(), migratedTogglePath());
  } catch {
    // best effort — the block write already reconciled the gate for reads
  }
}

/** Active profile's `skills` gate (migrating the legacy list in on first read). */
export function skillGate(ctx: ExtensionContext): ToggleGate {
  const gate = parseToggleGate(ctx.readScopedSettings("skills"));
  if (gate !== undefined) return gate;
  if (existsSync(togglePath())) {
    migrateLegacyToggle(ctx);
    return parseToggleGate(ctx.readScopedSettings("skills")) ?? {};
  }
  return { disabled: [...readDisabled()].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
}

/** Global switch — host `enableSkillCommands`, read from GLOBAL settings only. */
export function skillsGloballyOn(ctx: ExtensionContext): boolean {
  return SettingsManager.create(ctx.cwd, getAgentDir()).getEnableSkillCommands();
}

/** The only two skill roots sypi surfaces, project override first (wins on collision). */
export function sypiRoots(
  cwd: string,
  projectTrusted: boolean,
): Array<{ dir: string; source: SypiSkill["source"] }> {
  const roots: Array<{ dir: string; source: SypiSkill["source"] }> = [];
  const override = projectOverrideDir(cwd);
  if (projectTrusted && override !== undefined) {
    roots.push({ dir: join(override, "skills"), source: "project" });
  }
  roots.push({ dir: join(getAgentDir(), "skills"), source: "user" });
  return roots;
}

/** Enumerate SyPi-root skills with host loader; first root wins name collisions. */
export function loadSypiSkills(ctx: ExtensionContext): SypiSkill[] {
  const byName = new Map<string, SypiSkill>();
  for (const root of sypiRoots(ctx.cwd, ctx.isProjectTrusted())) {
    for (const skill of loadSkillsFromDir({ dir: root.dir, source: root.source }).skills) {
      if (!byName.has(skill.name)) byName.set(skill.name, { skill, source: root.source });
    }
  }
  return [...byName.values()];
}

/** Enabled sypi skills: global switch on, active profile's gate allows. */
export function enabledSkills(ctx: ExtensionContext): SypiSkill[] {
  if (!skillsGloballyOn(ctx)) return [];
  const gate = skillGate(ctx);
  return loadSypiSkills(ctx).filter((entry) => gateAllows(gate, entry.skill.name));
}

/** Matches the host `<available_skills>` system-prompt block. */
const NATIVE_SKILLS_BLOCK =
  /\n*(?:The following skills provide specialized instructions[\s\S]*?)?<available_skills>[\s\S]*?<\/available_skills>/g;

/** One `<skill>…</skill>` entry as `formatSkillsForPrompt` emits it. */
const SKILL_ENTRY =
  /  <skill>\n    <name>([\s\S]*?)<\/name>\n    <description>[\s\S]*?<\/description>\n    <location>([\s\S]*?)<\/location>\n  <\/skill>/g;

/** Names already sent in full this session. */
const emittedDescriptions = new Set<string>();
let lastSkillsSignature: string | undefined;

/** Reset description compaction when a new extension instance is registered. */
export function resetEmittedDescriptions(): void {
  emittedDescriptions.clear();
}

function compactEmittedSkills(block: string): string {
  return block.replace(SKILL_ENTRY, (full: string, name: string, location: string) => {
    if (emittedDescriptions.has(name)) {
      return `  <skill name="${name}" location="${location}" />`;
    }
    emittedDescriptions.add(name);
    return full;
  });
}

/** Rebuild the host skill block while retaining the per-session compaction behavior. */
export function buildSkillsPrompt(current: string, skills: SypiSkill["skill"][]): string {
  const signature = skills
    .map((skill) => skill.name)
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join("\u0000");
  if (signature !== lastSkillsSignature) {
    emittedDescriptions.clear();
    lastSkillsSignature = signature;
  }
  return (
    current.replace(NATIVE_SKILLS_BLOCK, "") + compactEmittedSkills(formatSkillsForPrompt(skills))
  );
}

/** Matches an expanded skill block and captures its location. */
const EXPANDED_SKILL_BLOCK = /<skill name="[^"\n]*" location="([^"\n]*)">[\s\S]*?<\/skill>/g;

const REMOVED_BLOCK_NOTICE =
  "[sypi-skills removed a skill block whose source is outside the sypi skill roots]";

/** Strip expanded skill blocks whose location is outside the allowed SyPi roots. */
export function stripForeignSkillBlocks(
  text: string,
  allowedRoots: readonly string[],
): string | undefined {
  let changed = false;
  const stripped = text.replace(EXPANDED_SKILL_BLOCK, (block: string, location: string) => {
    if (allowedRoots.some((root) => location.startsWith(root + sep))) return block;
    changed = true;
    return REMOVED_BLOCK_NOTICE;
  });
  return changed ? stripped : undefined;
}

/** `[source, trust, manual?]` flags shared by the text listing and picker rows. */
export function skillFlags(entry: SypiSkill, projectTrusted: boolean): string[] {
  const trust = entry.source === "user" || projectTrusted ? "trusted" : "untrusted";
  const flags = [entry.source, trust];
  if (entry.skill.disableModelInvocation) flags.push("manual");
  return flags;
}

export function formatSkillLine(
  entry: SypiSkill,
  gate: ToggleGate,
  projectTrusted: boolean,
): string {
  const state = gateAllows(gate, entry.skill.name) ? "on" : "off";
  return `${state.padEnd(3)} ${entry.skill.name} — ${entry.skill.description} [${skillFlags(entry, projectTrusted).join(", ")}]`;
}

/** Bare `/skills` header line: global switch + which profile toggles apply to. */
export function skillsHeader(ctx: ExtensionContext): string {
  const perProfile = ctx.readScopedSettings("skills") !== undefined;
  const globalState = skillsGloballyOn(ctx) ? "on" : "off";
  const active = ctx.activeProfileName ?? "personal";
  const suffix = perProfile ? ` · toggles: profile "${active}"` : "";
  return `skills: ${globalState} (global — /skills on|off)${suffix}`;
}
