import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme, loadSkillsFromDir } from "@synthryn/sypi-coding-agent";
import type { SelectItem } from "@synthryn/sypi-tui";
import {
  activeProfile,
  type FormStep,
  gateAllows,
  getProfileField,
  type Profile,
  type ProfileField,
  profileFieldCatalog,
  projectOverrideDir,
  readProfile,
  type ResolvedProfileField,
  resolveProfileField,
  runForm,
  setActiveProfile,
  stateDir,
  sypiHome,
  type ToggleGate,
  writeProfile,
} from "./deps.ts";
import { pickOverlay } from "./profile-board.ts";

// ── extension gating ─────────────────────────────────────────────────────────

/**
 * Only product composition may declare an optional extension. This profile
 * domain never scans its checkout to infer a release's optional set.
 */
export function knownExtensions(declared: readonly string[] = []): string[] {
  return [...new Set(declared)].toSorted();
}

export function profileExtensionNames(profile: Profile): string[] {
  return knownExtensions([
    ...(profile.extensions?.enabled ?? []),
    ...(profile.extensions?.disabled ?? []),
  ]);
}

/**
 * Re-apply the active profile. Extensions and MCP servers cannot hot-apply
 * (Pi resolves them only at load), so this does a clean `ctx.reload()` and the
 * host re-reads the gate; hot domains (theme, effort) follow `onProfileChange`.
 */
export async function applyActiveProfile(ctx: ExtensionCommandContext): Promise<void> {
  // reload() tears the session down (session_shutdown fires) and invalidates
  // this ctx — Pi's guard throws on ANY later use. So this await is the last
  // statement here, and every caller treats applyActiveProfile as its final
  // ctx use. reload has no withSession seam (switchSession/newSession/fork
  // do); post-reload work belongs in a session_start (reason "reload")
  // handler. Pattern: core/stale.ts.
  await ctx.reload();
}

export async function switchProfile(name: string, ctx: ExtensionCommandContext): Promise<void> {
  try {
    setActiveProfile(name);
  } catch (error) {
    ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
    return;
  }
  ctx.ui.notify(`profile: ${name}`, "info");
  await applyActiveProfile(ctx);
}

// ── /profile editor ─────────────────────────────────────────────────

/** Mirrors Pi's thinking levels for the effort row (no cross-extension import). */
export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Sub-picker sentinel meaning "clear this profile field". */
const UNSET = "";

/** Is a configured MCP server on? (Absent or non-false `enabled` counts as on.) */
export function mcpServerOn(mcp: Record<string, unknown> | undefined, name: string): boolean {
  const raw = mcp?.[name];
  if (typeof raw !== "object" || raw === null) return true;
  return (raw as Record<string, unknown>)["enabled"] !== false;
}

/** Flip one MCP server's `enabled` flag (absent flag means on). */
export function toggleMcpServer(
  mcp: Record<string, unknown> | undefined,
  name: string,
): Record<string, unknown> {
  const next = { ...mcp };
  const raw = next[name];
  const server: Record<string, unknown> =
    typeof raw === "object" && raw !== null ? { ...(raw as Record<string, unknown>) } : {};
  if (server["enabled"] === false) delete server["enabled"];
  else server["enabled"] = false;
  next[name] = server;
  return next;
}

/** Read-modify-write one profile file; returns the written profile (undefined when unreadable). */
export function updateProfile(
  name: string,
  patch: (profile: Profile) => Profile,
): Profile | undefined {
  const profile = readProfile(name);
  if (profile === undefined) return undefined;
  const next = patch(profile);
  writeProfile(next);
  return next;
}

function gateCounts(gate: ToggleGate | undefined, names: readonly string[]): string {
  const off = names.filter((name) => !gateAllows(gate, name)).length;
  return `${names.length - off} on / ${off} off`;
}

export function buildEditorRows(
  profile: Profile,
  known: { extensions: readonly string[]; skills?: readonly string[] },
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField = (
    path,
    defaultValue,
  ) => {
    const value = getProfileField(profile, path);
    return value === undefined
      ? { value: defaultValue, source: "default" }
      : { value, source: "profile" };
  },
): SelectItem[] {
  const gateable = known.extensions.filter((name) => name !== "sypi-profile");
  const effectiveExtensions = valueOf("extensions").value as ToggleGate | undefined;
  const effectiveSkills = valueOf("skills").value as ToggleGate | undefined;
  const effectiveMcp = valueOf("mcp").value as Record<string, unknown> | undefined;
  const mcpNames = Object.keys(effectiveMcp ?? {});
  const mcpOff = mcpNames.filter((name) => !mcpServerOn(effectiveMcp, name)).length;
  const configuredSkills = [
    ...(profile.skills?.enabled ?? []),
    ...(profile.skills?.disabled ?? []),
  ];
  const skillNames = known.skills ?? [...new Set(configuredSkills)].toSorted();
  const model = valueOf("model");
  const effort = valueOf("effort");
  const permissions = valueOf("permissions", "personal");
  const subagentPreset = valueOf("subagentPreset", "stored preset");
  const filler = valueOf("inclean.filler", true);
  return [
    { value: "use", label: "use", description: `switch to "${profile.name}" and reload` },
    {
      value: "extensions",
      label: "extensions ",
      description: gateCounts(effectiveExtensions, gateable),
    },
    {
      value: "skills",
      label: "skills ",
      description:
        skillNames.length === 0
          ? "inherits available skills"
          : gateCounts(effectiveSkills, skillNames),
    },
    {
      value: "mcp",
      label: "mcp ",
      description:
        mcpNames.length === 0
          ? "(no servers configured)"
          : `${mcpNames.length - mcpOff} on / ${mcpOff} off`,
    },
    {
      value: "subagentPreset",
      label: "subagent preset ",
      description: profileValueDescription(subagentPreset),
    },
    { value: "model", label: "model ", description: profileValueDescription(model) },
    { value: "effort", label: "effort ", description: profileValueDescription(effort) },
    {
      value: "permissions",
      label: "permissions ",
      description: profileValueDescription(permissions),
    },
    {
      value: "inclean",
      label: "input clean ",
      description: `${filler.value === false ? "filler off" : "filler on"} · ${profileValueSourceLabel(filler.source)}`,
    },
    { value: "commands", label: "commands ", description: commandsSummary(profile) },
    {
      value: "settings",
      label: "profile settings ",
      description: settingsSummary(profile, valueOf),
    },
    { value: "duplicate", label: "duplicate ", description: "copy to a new profile" },
    { value: "delete", label: "delete ", description: `remove "${profile.name}"` },
    {
      value: "reset",
      label: "reset to defaults ",
      description: "restore roster / rulesets / this profile",
    },
  ];
}

function profileValueSourceLabel(source: ResolvedProfileField["source"]): string {
  switch (source) {
    case "profile":
      return "profile override";
    case "project":
      return "trusted project";
    default:
      return "code default";
  }
}

/** Compact display value used by profile settings and editor rows. */
export function fieldValueLabel(value: unknown): string {
  if (value === undefined) return "(default)";
  if (Array.isArray(value)) return value.length === 0 ? "(empty)" : value.join(", ");
  if (typeof value === "object" && value !== null) return "(set — edit in the JSON)";
  return String(value);
}

/** Effective value plus the layer responsible for it. */
export function profileValueDescription(field: ResolvedProfileField): string {
  const value = field.value === undefined ? "inherited" : fieldValueLabel(field.value);
  return `${value} · ${profileValueSourceLabel(field.source)}`;
}

export function profileFieldResolver(
  name: string,
  ctx: ExtensionCommandContext,
): (path: string, defaultValue?: unknown) => ResolvedProfileField {
  const trusted = ctx.isProjectTrusted();
  const isActive = name === activeProfile(ctx.cwd, trusted);
  return (path, defaultValue) => {
    let fallback = defaultValue;
    if (isActive && path === "model" && ctx.model !== undefined) {
      fallback = `${ctx.model.provider}/${ctx.model.id}`;
    } else if (isActive && path === "effort" && ctx.thinkingLevel !== undefined) {
      fallback = ctx.thinkingLevel;
    }
    return resolveProfileField(name, path, {
      cwd: ctx.cwd,
      trusted,
      defaultValue: fallback,
    });
  };
}

/** Fields editable as context policy; theme is global and lives in `/settings`. */
export function editableProfileFields(): ProfileField[] {
  return profileFieldCatalog().filter((field) => field.path !== "theme");
}

/** Provenance summary for profile-owned settings. */
export function settingsSummary(
  profile: Profile,
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField = (path) => ({
    value: getProfileField(profile, path),
    source: getProfileField(profile, path) === undefined ? "default" : "profile",
  }),
): string {
  const sources = editableProfileFields().map((field) => valueOf(field.path).source);
  const profileCount = sources.filter((source) => source === "profile").length;
  const projectCount = sources.filter((source) => source === "project").length;
  if (profileCount === 0 && projectCount === 0) return "inherits code defaults";
  const parts: string[] = [];
  if (profileCount > 0)
    parts.push(`${profileCount} profile override${profileCount === 1 ? "" : "s"}`);
  if (projectCount > 0)
    parts.push(`${projectCount} trusted project override${projectCount === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** What this profile's `commands` block does, for the "commands" row. */
export function commandsSummary(profile: Profile): string {
  const rules = profile.commands;
  const parts: string[] = [];
  const hidden = rules?.hidden?.length ?? 0;
  const disabled = rules?.disabled?.length ?? 0;
  const renamed = Object.keys(rules?.rename ?? {}).length;
  const aliased = Object.keys(rules?.alias ?? {}).length;
  if (hidden > 0) parts.push(`${hidden} hidden`);
  if (disabled > 0) parts.push(`${disabled} disabled`);
  if (renamed > 0) parts.push(`${renamed} renamed`);
  if (aliased > 0) parts.push(`${aliased} aliased`);
  return parts.length > 0 ? parts.join(" · ") : "every command as registered";
}

/** Skill names under the sypi skill roots (project root only when trusted). */
function knownSkillNames(cwd: string, projectTrusted: boolean): string[] {
  const names = new Set<string>();
  const roots: Array<{ dir: string; source: "user" | "project" }> = [
    { dir: stateDir("skills"), source: "user" },
  ];
  const override = projectOverrideDir(cwd);
  if (projectTrusted && override !== undefined) {
    roots.push({ dir: join(override, "skills"), source: "project" });
  }
  for (const root of roots) {
    for (const skill of loadSkillsFromDir({ dir: root.dir, source: root.source }).skills) {
      names.add(skill.name);
    }
  }
  return [...names].toSorted();
}

export interface ProfileEditorInventory {
  readonly skills: () => readonly string[];
}

/** Load expensive skill metadata only when its drill-down opens, once per command. */
export function createProfileEditorInventory(
  cwd: string,
  projectTrusted: boolean,
  load: (cwd: string, projectTrusted: boolean) => string[] = knownSkillNames,
): ProfileEditorInventory {
  let skills: readonly string[] | undefined;
  return {
    skills: () => {
      skills ??= load(cwd, projectTrusted);
      return skills;
    },
  };
}

/** Preset names from sypi-subagents' store (read generically, no import). */
export function knownPresets(): string[] {
  const names = new Set<string>(["personal", "work"]);
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(sypiHome(), "subagents.json"), "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      for (const prefs of Object.values(parsed)) {
        if (typeof prefs !== "object" || prefs === null) continue;
        const presets = (prefs as Record<string, unknown>)["presets"];
        if (typeof presets === "object" && presets !== null) {
          for (const key of Object.keys(presets)) names.add(key);
        }
      }
    }
  } catch {
    // no subagents store yet — seed names only
  }
  return [...names].toSorted();
}

export function knownRulesets(): string[] {
  const names = new Set<string>(["default"]);
  try {
    for (const file of readdirSync(join(sypiHome(), "permissions"))) {
      if (file.endsWith(".jsonl")) names.add(file.slice(0, -6));
    }
  } catch {
    // no rulesets dir yet
  }
  return [...names].toSorted();
}

/** Reopen a toggle list until Esc; every selection toggles + persists. Returns dirty. */
export async function toggleLoop(
  ctx: ExtensionCommandContext,
  getItems: () => SelectItem[],
  onToggle: (value: string) => void,
): Promise<boolean> {
  let dirty = false;
  let lastIndex = 0;
  for (;;) {
    const items = getItems();
    if (items.length === 0) return dirty;
    const chosen = await pickOverlay(ctx, items, Math.min(lastIndex, items.length - 1));
    if (chosen === undefined) return dirty;
    lastIndex = Math.max(
      0,
      items.findIndex((item) => item.value === chosen),
    );
    onToggle(chosen);
    dirty = true;
  }
}

export function gateItems(names: readonly string[], gate: ToggleGate | undefined): SelectItem[] {
  return names.map((name) => ({
    value: name,
    label: name,
    description: gateAllows(gate, name) ? "on" : "off",
  }));
}

/** Pick one value from `options` (or "(unset)" to clear); persists to `field`. */
export async function pickField(
  ctx: ExtensionCommandContext,
  name: string,
  field: "subagentPreset" | "effort" | "permissions",
  options: readonly string[],
  current: string | undefined,
): Promise<boolean> {
  const items: SelectItem[] = [
    { value: UNSET, label: "(unset)", description: "clear — use the default" },
    ...options.map((option) => ({ value: option, label: option })),
  ];
  const activeIndex = current === undefined ? 0 : items.findIndex((item) => item.value === current);
  const chosen = await pickOverlay(ctx, items, Math.max(0, activeIndex));
  if (chosen === undefined) return false;
  updateProfile(name, (profile) => {
    const next = { ...profile };
    if (chosen === UNSET) delete next[field];
    else next[field] = chosen;
    return next;
  });
  return true;
}

/** Free-text model editor; empty input clears the profile override. */
export async function inputField(
  ctx: ExtensionCommandContext,
  name: string,
  field: "model",
  placeholder: string,
  current: string | undefined,
): Promise<boolean> {
  const fieldStep: FormStep = {
    kind: "input",
    key: field,
    title: `${field} for profile "${name}"`,
    placeholder: current ?? placeholder,
  };
  const result = await runForm(ctx, [fieldStep], getSelectListTheme(), "centered");
  if (result.aborted) return false;
  const value = result.values[field] ?? "";
  updateProfile(name, (profile) => {
    const next = { ...profile };
    const trimmed = value.trim();
    if (trimmed === "") delete next[field];
    else next[field] = trimmed;
    return next;
  });
  return true;
}

/** On/off picker for input filler-compress (sypi-inclean; default on); persists inclean.filler. */
export async function pickIncleanFiller(
  ctx: ExtensionCommandContext,
  name: string,
  current: boolean,
): Promise<boolean> {
  const items: SelectItem[] = [
    { value: "on", label: "on", description: "strip filler words from prose (default)" },
    { value: "off", label: "off", description: "ANSI-strip only" },
  ];
  const chosen = await pickOverlay(ctx, items, current ? 0 : 1);
  if (chosen === undefined) return false;
  updateProfile(name, (profile) => ({
    ...profile,
    inclean: { ...profile.inclean, filler: chosen === "on" },
  }));
  return true;
}
