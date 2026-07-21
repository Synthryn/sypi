/**
 * jardopi-profile — active-context switcher + profile editor (the "home base").
 *
 * Bare `/profile` opens a navigable picker anchored like native `/model`
 * (`ctx.ui.custom({overlay:false})`, in place of the editor — not a
 * centered floating pane): every profile with a one-line theme/provider hint,
 * the active one preselected and marked `*`. Selecting a profile opens an
 * EDITOR (same mechanism) whose rows drill into sub-pickers — extensions
 * on/off, skills on/off, mcp servers on/off,
 * subagent preset, model, effort, permissions ruleset, theme — all persisted
 * to the profile JSON via core `writeProfile`. The editor's `use` row (and the
 * `/profile <name>` fast-path) switches via core `setActiveProfile`.
 *
 * Enforcement: Pi resolves WHICH extensions load only at (re)load
 * time, from settings.json — a package entry's `extensions` filter patterns
 * (`-<path>` force-excludes, exactly what `pi config` writes; applied by
 * `DefaultPackageManager.resolve()` → `applyPatterns`). There is no runtime
 * enable/disable API and `resources_discover` cannot contribute extension
 * paths. So on every switch this extension syncs the active profile's
 * extension gate into the jardopi package entry's filter and then does a clean
 * `ctx.reload()` — extensions and MCP servers (jardopi-mcp reconnects on the
 * reload's session_start) cannot hot-apply; theme/effort/preset/permissions
 * re-read the active profile on their own (`onProfileChange` or per-call).
 * jardopi-profile itself is never gated (self-lockout guard). When jardopi is
 * not installed as a Pi package (dev `pi -e` paths), the gate is a no-op.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  PackageSource,
} from "@earendil-works/pi-coding-agent";
import {
  DefaultPackageManager,
  getSelectListTheme,
  loadSkillsFromDir,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
  AutocompleteItem,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import type { Profile, ToggleGate } from "../../core/index.ts";
import {
  activeProfile,
  agentDir,
  boardWithSeparator,
  DEFAULT_PROFILE,
  gateAllows,
  incleanFillerEnabled,
  jardopiHome,
  listProfiles,
  profilePath,
  projectOverrideDir,
  readProfile,
  readState,
  setActiveProfile,
  setGateEntry,
  stateDir,
  writeProfile,
  writeState,
} from "../../core/index.ts";

const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

/** One-line hint for a profile row: theme + provider drawn from the JSON. */
export function profileSummary(profile: Profile | undefined): string {
  if (profile === undefined) return "(unreadable)";
  const parts: string[] = [];
  if (profile.theme !== undefined && profile.theme !== "") parts.push(`theme:${profile.theme}`);
  if (profile.model !== undefined && profile.model !== "") {
    const slash = profile.model.indexOf("/");
    parts.push(slash > 0 ? profile.model.slice(0, slash) : profile.model);
  }
  return parts.length > 0 ? parts.join(" · ") : "(no details)";
}

export interface ProfileMenu {
  items: SelectItem[];
  /** Index of the active profile in `items`, or -1 when it is not listed. */
  activeIndex: number;
  active: string;
}

/** Build the picker rows: value = name, label marks the active one with `*`. */
export function buildProfileMenu(cwd?: string): ProfileMenu {
  const names = listProfiles();
  const active = activeProfile(cwd);
  const items: SelectItem[] = names.map((name) => ({
    value: name,
    label: name === active ? `${name} *` : name,
    description: profileSummary(readProfile(name)),
  }));
  return { items, activeIndex: names.indexOf(active), active };
}

/**
 * Wire a `SelectList` overlay component: active row preselected, `onSelect`
 * resolves with the chosen item's value, `onCancel` (Esc) resolves undefined.
 * `listTheme` is injected so tests can drive it without an initialized theme.
 */
export function createProfilePicker(
  items: SelectItem[],
  activeIndex: number,
  listTheme: SelectListTheme,
  done: (value: string | undefined) => void,
): SelectList {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

/**
 * Show a SelectList anchored like native `/model` (`overlay:false` —
 * in place of the editor, not a centered floating pane) and resolve the
 * chosen value (undefined on Esc).
 */
async function pickOverlay(
  ctx: ExtensionCommandContext,
  items: SelectItem[],
  activeIndex: number,
): Promise<string | undefined> {
  return await ctx.ui.custom<string | undefined>(
    (_tui, _theme, _keybindings, done) =>
      boardWithSeparator(createProfilePicker(items, activeIndex, getSelectListTheme(), done)),
    { overlay: false },
  );
}

// ── extension gating ─────────────────────────────────────────────────────────

/** Root of the jardopi package this extension is running from. */
const PACKAGE_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** Names of every jardopi extension shipped in this package (folder names). */
export function knownExtensions(root: string = PACKAGE_ROOT): string[] {
  try {
    const dir = join(root, "extensions");
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "index.ts")))
      .map((entry) => entry.name)
      .toSorted();
  } catch {
    // package layout unavailable — nothing to gate
    return [];
  }
}

/** Extensions a profile turns off. `jardopi-profile` itself is never gated. */
export function disabledExtensionsFor(
  profile: Profile | undefined,
  known: readonly string[],
): string[] {
  return known.filter(
    (name) => name !== "jardopi-profile" && !gateAllows(profile?.extensions, name),
  );
}

/** Pi package-filter force-exclude patterns for a set of disabled extensions. */
export function gatePatterns(disabled: readonly string[]): string[] {
  return disabled.map((name) => `-extensions/${name}/index.ts`);
}

/**
 * Replace the jardopi-managed patterns of a package `extensions` filter with
 * `patterns`, preserving any pattern that does not target a jardopi extension
 * (e.g. entries the user wrote via `pi config`).
 */
export function mergeGatePatterns(
  existing: readonly string[],
  known: readonly string[],
  patterns: readonly string[],
): string[] {
  const managed = new Set(known.map((name) => `extensions/${name}/index.ts`));
  const kept = existing.filter((entry) => {
    const stripped =
      entry.startsWith("!") || entry.startsWith("+") || entry.startsWith("-")
        ? entry.slice(1)
        : entry;
    return !managed.has(stripped);
  });
  return [...kept, ...patterns];
}

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    // one of the paths does not exist
    return false;
  }
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Sync the active profile's extension gate into Pi's global settings: find the
 * jardopi package entry (the one whose installed path is this package) and set
 * its `extensions` filter to force-exclude every disabled extension. Returns
 * true when settings changed (a `ctx.reload()` is then needed to apply).
 * No-ops when jardopi is not configured as a Pi package (dev `pi -e` mode).
 */
export async function syncExtensionGate(cwd: string): Promise<boolean> {
  const known = knownExtensions();
  if (known.length === 0) return false;
  const patterns = gatePatterns(disabledExtensionsFor(readProfile(activeProfile(cwd)), known));
  const settingsManager = SettingsManager.create(cwd, agentDir());
  const packageManager = new DefaultPackageManager({
    cwd,
    agentDir: agentDir(),
    settingsManager,
  });
  const entry = packageManager
    .listConfiguredPackages()
    .find(
      (pkg) =>
        pkg.scope === "user" &&
        pkg.installedPath !== undefined &&
        samePath(pkg.installedPath, PACKAGE_ROOT),
    );
  if (entry === undefined) return false;
  const packages: PackageSource[] = [...(settingsManager.getGlobalSettings().packages ?? [])];
  const index = packages.findIndex(
    (pkg) => (typeof pkg === "string" ? pkg : pkg.source) === entry.source,
  );
  const raw = packages[index];
  if (raw === undefined) return false;
  const pkg = typeof raw === "string" ? { source: raw } : { ...raw };
  const merged = mergeGatePatterns(pkg.extensions ?? [], known, patterns);
  if (arraysEqual(merged, pkg.extensions ?? [])) return false;
  if (merged.length > 0) pkg.extensions = merged;
  else delete pkg.extensions;
  const filtered =
    pkg.autoload !== undefined ||
    pkg.extensions !== undefined ||
    pkg.skills !== undefined ||
    pkg.prompts !== undefined ||
    pkg.themes !== undefined;
  packages[index] = filtered ? pkg : pkg.source;
  settingsManager.setPackages(packages);
  await settingsManager.flush();
  return true;
}

/**
 * Re-apply the active profile. The extension set and MCP servers cannot
 * hot-apply — Pi resolves extensions from settings only at (re)load, and
 * jardopi-mcp connects on session_start — so this syncs the extension gate
 * and then does a clean `ctx.reload()` (the reload
 * fires session_shutdown + session_start(reason:"reload"), re-running every
 * domain). Hot domains (theme, effort) also follow `onProfileChange` directly.
 */
async function applyActiveProfile(ctx: ExtensionCommandContext): Promise<void> {
  try {
    await syncExtensionGate(ctx.cwd);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`profile: extension gate not synced — ${message}`, "warning");
  }
  // reload() tears the session down (session_shutdown fires) and invalidates
  // this ctx — Pi's guard throws on ANY later use. So this await is the last
  // statement here, and every caller treats applyActiveProfile as its final
  // ctx use. reload has no withSession seam (switchSession/newSession/fork
  // do); post-reload work belongs in a session_start (reason "reload")
  // handler. Pattern: core/stale.ts.
  await ctx.reload();
}

/** Switch the active profile via core, then re-apply every profile domain. */
async function switchProfile(name: string, ctx: ExtensionCommandContext): Promise<void> {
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

/** Mirrors Pi's thinking levels for the effort row (no cross-extension import, L1). */
const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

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

/** Rows of the profile editor overlay; each drills into a sub-picker. */
export function buildEditorRows(
  profile: Profile,
  known: { extensions: readonly string[]; skills: readonly string[] },
): SelectItem[] {
  const gateable = known.extensions.filter((name) => name !== "jardopi-profile");
  const mcpNames = Object.keys(profile.mcp ?? {});
  const mcpOff = mcpNames.filter((name) => !mcpServerOn(profile.mcp, name)).length;
  return [
    { value: "use", label: "use", description: `switch to "${profile.name}" and reload` },
    {
      value: "explain",
      label: "explain",
      description: "plain-language rundown of what this profile's settings do",
    },
    {
      value: "extensions",
      label: "extensions ",
      description: gateCounts(profile.extensions, gateable),
    },
    { value: "skills", label: "skills ", description: gateCounts(profile.skills, known.skills) },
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
      description: profile.subagentPreset ?? "(stored preset)",
    },
    { value: "model", label: "model ", description: profile.model ?? "(unset)" },
    { value: "effort", label: "effort ", description: profile.effort ?? "(unset)" },
    { value: "permissions", label: "permissions ", description: profile.permissions ?? "default" },
    { value: "theme", label: "theme ", description: profile.theme ?? "(unset)" },
    {
      value: "inclean",
      label: "input clean ",
      description: incleanFillerEnabled(profile) ? "filler on" : "filler off",
    },
    {
      value: "reset",
      label: "reset to defaults ",
      description: "restore roster / rulesets / this profile",
    },
  ];
}

/** Skill names under the jardopi skill roots (project root only when trusted). */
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

/** Preset names from jardopi-subagents' store (read generically — L1, no import). */
function knownPresets(): string[] {
  const names = new Set<string>(["personal", "work"]);
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(jardopiHome(), "subagents.json"), "utf8"));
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

/** Ruleset names in jardopi/permissions/ plus the built-in default. */
function knownRulesets(): string[] {
  const names = new Set<string>(["default"]);
  try {
    for (const file of readdirSync(join(jardopiHome(), "permissions"))) {
      if (file.endsWith(".jsonl")) names.add(file.slice(0, -6));
    }
  } catch {
    // no rulesets dir yet
  }
  return [...names].toSorted();
}

/** Reopen a toggle list until Esc; every selection toggles + persists. Returns dirty. */
async function toggleLoop(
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

function gateItems(names: readonly string[], gate: ToggleGate | undefined): SelectItem[] {
  return names.map((name) => ({
    value: name,
    label: name,
    description: gateAllows(gate, name) ? "on" : "off",
  }));
}

/** Pick one value from `options` (or "(unset)" to clear); persists to `field`. */
async function pickField(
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

/** Free-text field editor (model, theme); empty input clears the field. */
async function inputField(
  ctx: ExtensionCommandContext,
  name: string,
  field: "model" | "theme",
  placeholder: string,
  current: string | undefined,
): Promise<boolean> {
  const value = await ctx.ui.input(`${field} for profile "${name}"`, current ?? placeholder);
  if (value === undefined) return false;
  updateProfile(name, (profile) => {
    const next = { ...profile };
    const trimmed = value.trim();
    if (trimmed === "") delete next[field];
    else next[field] = trimmed;
    return next;
  });
  return true;
}

/** On/off picker for input filler-compress (jardopi-inclean; default on); persists inclean.filler. */
async function pickIncleanFiller(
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

// ── reset to defaults ────────────────────────────────────────────────

/** Domains the reset escape hatch can restore to bundled defaults. */
type ResetDomain = "roster" | "rulesets" | "profile";

function isResetDomain(value: string): value is ResetDomain {
  return value === "roster" || value === "rulesets" || value === "profile";
}

/**
 * On-disk target for a reset domain, via core path helpers so
 * PI_CODING_AGENT_DIR is honored. These MIRROR where jardopi-subagents seeds its
 * roster (`subagents/roster/*.md`) and jardopi-permissions its rulesets
 * (`permissions/<name>.jsonl`) — those extensions cannot be imported (L1), so
 * the paths are reconstructed from `jardopiHome()`. jardopiHome (not `stateDir`)
 * is used so probing a domain never CREATES the very dir we are about to back up.
 */
function resetTarget(domain: ResetDomain, name: string): string {
  switch (domain) {
    case "roster":
      return join(jardopiHome(), "subagents", "roster");
    case "rulesets":
      return join(jardopiHome(), "permissions");
    case "profile":
      return profilePath(name);
  }
}

/** Human label for a reset domain (confirm text + notices). */
function resetLabel(domain: ResetDomain, name: string): string {
  switch (domain) {
    case "roster":
      return "subagent roster";
    case "rulesets":
      return "permission rulesets";
    case "profile":
      return `profile "${name}"`;
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `yyyymmdd-hhmmss` local-time stamp for a `.bak-<stamp>` backup sibling. */
function backupStamp(now: Date): string {
  const date = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `${date}-${time}`;
}

/**
 * Reset one domain: back up its on-disk target to a `<target>.bak-<stamp>`
 * sibling (rename — never delete), then restore defaults. This extension owns
 * the profile seeds (SEED_PROFILES) so a profile is re-seeded here immediately;
 * it CANNOT re-run another extension's seeder (L1), so roster/rulesets are left
 * for their own `session_start` seeders on the next /reload. Returns whether a
 * profile file was written (so the editor re-applies an active-profile reset).
 */
function resetDomain(
  domain: ResetDomain,
  name: string,
  stamp: string,
  ctx: ExtensionCommandContext,
): boolean {
  const target = resetTarget(domain, name);
  const label = resetLabel(domain, name);
  if (!existsSync(target)) {
    ctx.ui.notify(`reset: ${label} — nothing to reset (already at defaults)`, "info");
    return false;
  }
  const backup = `${target}.bak-${stamp}`;
  renameSync(target, backup);
  if (domain === "profile") {
    // Owned seed: a custom (unseeded) profile resets to an empty body = pure
    // defaults; a bundled one (personal/work or a preset) keeps its baseline.
    writeProfile({ name, ...bundledProfileBody(name) });
    ctx.ui.notify(`reset: ${label} backed up to ${backup} — re-seeded now`, "info");
    return true;
  }
  ctx.ui.notify(`reset: ${label} backed up to ${backup} — /reload to re-seed defaults`, "info");
  return false;
}

/**
 * The "reset to defaults" editor row: pick a domain (or all), confirm with an
 * explicit warning naming what will be reset, then back up + restore. A
 * cancelled picker or confirm is a no-op. Returns whether the profile JSON was
 * rewritten (drives the editor's re-apply on close for an active-profile reset).
 */
async function resetToDefaults(name: string, ctx: ExtensionCommandContext): Promise<boolean> {
  const items: SelectItem[] = [
    { value: "roster", label: "subagent roster", description: "subagents/roster/*.md" },
    { value: "rulesets", label: "permission rulesets", description: "permissions/*.jsonl" },
    { value: "profile", label: "this profile", description: `profiles/${name}.json` },
    {
      value: "everything",
      label: "everything above",
      description: "roster + rulesets + this profile",
    },
  ];
  const chosen = await pickOverlay(ctx, items, 0);
  if (chosen === undefined) return false;
  let domains: ResetDomain[];
  if (chosen === "everything") domains = ["roster", "rulesets", "profile"];
  else if (isResetDomain(chosen)) domains = [chosen];
  else return false;
  const targets = domains.map((domain) => resetLabel(domain, name)).join(", ");
  const confirmed = await ctx.ui.confirm(
    "Reset to defaults?",
    `This backs up and resets ${targets}. Each target is first moved to a timestamped .bak sibling — nothing is deleted.`,
  );
  if (!confirmed) return false;
  const stamp = backupStamp(new Date());
  let wroteProfile = false;
  for (const domain of domains) {
    wroteProfile = resetDomain(domain, name, stamp, ctx) || wroteProfile;
  }
  return wroteProfile;
}

/** Run one editor row's sub-picker; returns whether the profile was written. */
async function editDomain(
  name: string,
  key: string,
  ctx: ExtensionCommandContext,
): Promise<boolean> {
  const profile = readProfile(name);
  if (profile === undefined) return false;
  switch (key) {
    case "extensions":
      return toggleLoop(
        ctx,
        () =>
          gateItems(
            knownExtensions().filter((ext) => ext !== "jardopi-profile"),
            readProfile(name)?.extensions,
          ),
        (value) => {
          updateProfile(name, (p) => ({
            ...p,
            extensions: setGateEntry(p.extensions, value, !gateAllows(p.extensions, value)),
          }));
        },
      );
    case "skills":
      return toggleLoop(
        ctx,
        () =>
          gateItems(knownSkillNames(ctx.cwd, ctx.isProjectTrusted()), readProfile(name)?.skills),
        (value) => {
          updateProfile(name, (p) => ({
            ...p,
            skills: setGateEntry(p.skills, value, !gateAllows(p.skills, value)),
          }));
        },
      );
    case "mcp": {
      if (Object.keys(profile.mcp ?? {}).length === 0) {
        ctx.ui.notify(
          `no MCP servers configured — add "mcp" entries to jardopi/profiles/${name}.json (see /mcp)`,
          "info",
        );
        return false;
      }
      return toggleLoop(
        ctx,
        () => {
          const mcp = readProfile(name)?.mcp;
          return Object.keys(mcp ?? {})
            .toSorted()
            .map((server) => ({
              value: server,
              label: server,
              description: mcpServerOn(mcp, server) ? "on" : "off",
            }));
        },
        (value) => {
          updateProfile(name, (p) => ({ ...p, mcp: toggleMcpServer(p.mcp, value) }));
        },
      );
    }
    case "subagentPreset":
      return pickField(ctx, name, "subagentPreset", knownPresets(), profile.subagentPreset);
    case "effort":
      return pickField(ctx, name, "effort", EFFORT_LEVELS, profile.effort);
    case "permissions":
      return pickField(ctx, name, "permissions", knownRulesets(), profile.permissions);
    case "model":
      return inputField(ctx, name, "model", "provider/model-id", profile.model);
    case "theme":
      return inputField(ctx, name, "theme", "maple", profile.theme);
    case "inclean":
      return pickIncleanFiller(ctx, name, incleanFillerEnabled(profile));
    case "explain":
      ctx.ui.notify(renderExplain(name, profile), "info");
      return false;
    case "reset":
      return resetToDefaults(name, ctx);
    default:
      return false;
  }
}

/**
 * The per-profile editor overlay: rows drill into sub-pickers, Esc closes.
 * Edits to the ACTIVE profile change what must be loaded (extension gate, MCP
 * set, skill paths), so closing after a dirty edit re-applies like a switch.
 */
async function editProfile(name: string, ctx: ExtensionCommandContext): Promise<void> {
  let dirty = false;
  for (;;) {
    const profile = readProfile(name);
    if (profile === undefined) {
      ctx.ui.notify(`profile "${name}" is missing or invalid`, "error");
      break;
    }
    const rows = buildEditorRows(profile, {
      extensions: knownExtensions(),
      skills: knownSkillNames(ctx.cwd, ctx.isProjectTrusted()),
    });
    const chosen = await pickOverlay(ctx, rows, 0);
    if (chosen === undefined) break;
    if (chosen === "use") {
      await switchProfile(name, ctx);
      return;
    }
    dirty = (await editDomain(name, chosen, ctx)) || dirty;
  }
  if (dirty && name === activeProfile(ctx.cwd)) await applyActiveProfile(ctx);
}

/**
 * First-run profiles, seeded on session start. Each is minimal — every field falls back
 * to a default when absent — so a maximal profile stays a deliberate edit.
 */
const SEED_PROFILES: Record<string, Omit<Profile, "name">> = {
  personal: { permissions: "personal" },
  work: { permissions: "work" },
};

/**
 * Write the seed profiles + active-profile state on first run. Idempotent and
 * never destructive: an existing profile file or state.json is left untouched,
 * so a user's edits always win. L3 — writes only under `~/.pi/agent/jardopi/`.
 */
export function seedProfiles(): void {
  for (const [name, body] of Object.entries(SEED_PROFILES)) {
    if (existsSync(profilePath(name))) continue;
    writeProfile({ name, ...body });
  }
  // Presets are seeded as ordinary profiles so they are swappable via
  // the picker or `/profile <name>`. Same never-destructive guard: a user's
  // edited preset profile is left untouched. `/profile preset <name>`
  // re-materializes the pristine bundle on demand.
  for (const [name, preset] of Object.entries(PRESETS)) {
    if (existsSync(profilePath(name))) continue;
    writeProfile({ name, ...preset.body });
  }
  // Set the active profile only on a GENUINE first run: activeProfile unset AND
  // no state.json on disk. A present-but-unreadable state.json (torn write,
  // corruption) must never be "seeded" over — that would cause a silent
  // work→default profile switch. Core's readState keeps a last-known-good
  // cache for transient failures; here we just refuse to write the default
  // when a state file exists that we couldn't read.
  if (readState().activeProfile === undefined && !existsSync(join(jardopiHome(), "state.json"))) {
    writeState({ activeProfile: DEFAULT_PROFILE });
  }
}

/** True when state.json exists on disk but yielded no active profile — the
 *  corrupt-state case seedProfiles refuses to clobber; the caller
 *  surfaces it once per session. */
export function stateUnreadable(): boolean {
  return readState().activeProfile === undefined && existsSync(join(jardopiHome(), "state.json"));
}

// ── presets + explain ────────────────────────────────────────────────

/**
 * A named preset: a whole-profile body tuned for a task class, plus a one-line
 * plain summary. Presets deliberately tune BEHAVIOR only (thinking effort,
 * memory growth, compaction, observability) — never identity (permissions,
 * model, theme, extension/skill gates), which is per-machine and user-owned, so
 * a preset is safe to swap onto any machine without clobbering local choices.
 */
interface Preset {
  summary: string;
  body: Omit<Profile, "name">;
}

/**
 * The bundled presets. Each is a coherent config set the user swaps in as a
 * whole profile rather than fiddling per key. These are the substrate the
 * night/autonomy toggles snap into.
 */
const PRESETS: Record<string, Preset> = {
  lean: {
    summary: "fast + cheap: low effort, aggressive compaction, filler stripped",
    body: {
      effort: "low",
      compaction: { autoCompact: true, truncateToolResults: true },
      inclean: { filler: true },
    },
  },
  full: {
    summary: "max capability: high effort, memory + segments + tempo + billing on",
    body: {
      effort: "high",
      memory: { autoCapture: true, dream: true, reSearch: true },
      compaction: { autoCompact: true, segments: true },
      statusline: { tempo: true },
      cacheAttribution: true,
    },
  },
  paranoid: {
    summary: "cautious: nothing automatic, everything observable",
    body: {
      effort: "medium",
      memory: { autoCapture: false, dream: false, reSearch: false },
      compaction: { autoCompact: false, truncateToolResults: false },
      statusline: { tempo: true },
      cacheAttribution: true,
    },
  },
};

/** Preset names (sorted) — the values `/profile preset <name>` accepts. */
export function presetNames(): string[] {
  return Object.keys(PRESETS).toSorted();
}

/**
 * Bundled body for a profile name: a preset's body, else a personal/work seed,
 * else an empty body (a plain custom profile resets to pure defaults). Used by
 * both seeding and the reset escape hatch so a preset resets to its bundle.
 */
export function bundledProfileBody(name: string): Omit<Profile, "name"> {
  return PRESETS[name]?.body ?? SEED_PROFILES[name] ?? {};
}

/** Canonical JSON (recursively key-sorted) for order-insensitive equality. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

/**
 * Apply a preset: (re)materialize its bundle as its own profile, then switch to
 * it. A pristine or absent target is written straight through; an *edited*
 * preset profile is only overwritten after an explicit confirm (never silently
 * clobber a user's edits).
 */
async function applyPreset(name: string, ctx: ExtensionCommandContext): Promise<void> {
  const preset = PRESETS[name];
  if (preset === undefined) {
    ctx.ui.notify(`unknown preset "${name}" — available: ${presetNames().join(", ")}`, "error");
    return;
  }
  const materialized: Profile = { name, ...preset.body };
  const existing = readProfile(name);
  if (existing !== undefined && canonicalJson(existing) !== canonicalJson(materialized)) {
    const confirmed = await ctx.ui.confirm(
      `Apply the "${name}" preset?`,
      `This replaces your edited "${name}" profile with the bundled ${name} preset (${preset.summary}). The current file is overwritten, not backed up.`,
    );
    if (!confirmed) return;
  }
  writeProfile(materialized);
  ctx.ui.notify(`preset: applied "${name}"`, "info");
  await switchProfile(name, ctx);
}

/** `/profile preset [name]`: apply directly, or pick from a summary list. */
async function presetCommand(name: string, ctx: ExtensionCommandContext): Promise<void> {
  if (name !== "") {
    await applyPreset(name, ctx);
    return;
  }
  const items: SelectItem[] = presetNames().map((preset) => ({
    value: preset,
    label: preset,
    description: PRESETS[preset]?.summary ?? "",
  }));
  const chosen = await pickOverlay(ctx, items, 0);
  if (chosen !== undefined && chosen !== "") await applyPreset(chosen, ctx);
}

/** One explained setting: human label, current value, and what it does for you. */
export interface ExplainLine {
  label: string;
  value: string;
  does: string;
}

/** A per-key explainer: rendered only when the profile explicitly sets the key. */
interface SettingExplainer {
  label: string;
  does: string;
  isSet: (profile: Profile) => boolean;
  value: (profile: Profile) => string;
}

/** on/off text for a boolean toggle (called only when the flag is defined). */
function onOff(flag: boolean | undefined): string {
  return flag === true ? "on" : "off";
}

/** Plain summary of a toggle gate's current mode. */
function gateSummary(gate: ToggleGate | undefined): string {
  if (gate?.enabled !== undefined) {
    return gate.enabled.length > 0 ? `only ${gate.enabled.join(", ")}` : "none enabled";
  }
  if (gate?.disabled !== undefined && gate.disabled.length > 0) {
    return `all except ${gate.disabled.join(", ")}`;
  }
  return "all on";
}

/**
 * The static behavior-map: each profile key mapped to the plain-language effect
 * it has for the end user. Deterministic (no LLM) — the answer to "why did it do
 * that" is one lookup here. Nested behavioral toggles get their own entry so a
 * behavior maps to the exact setting that controls it.
 */
const EXPLAINERS: readonly SettingExplainer[] = [
  {
    label: "theme",
    does: "Sets the terminal color theme.",
    isSet: (p) => p.theme !== undefined,
    value: (p) => p.theme ?? "",
  },
  {
    label: "model",
    does: "Picks which model handles your turns.",
    isSet: (p) => p.model !== undefined,
    value: (p) => p.model ?? "",
  },
  {
    label: "effort",
    does: "Sets the default thinking depth — higher means more reasoning, slower and pricier.",
    isSet: (p) => p.effort !== undefined,
    value: (p) => p.effort ?? "",
  },
  {
    label: "permissions",
    does: "Chooses which permission ruleset gates tool use (what needs your approval).",
    isSet: (p) => p.permissions !== undefined,
    value: (p) => p.permissions ?? "",
  },
  {
    label: "extensions",
    does: "Turns jardopi extensions on or off for this profile.",
    isSet: (p) => p.extensions !== undefined,
    value: (p) => gateSummary(p.extensions),
  },
  {
    label: "skills",
    does: "Turns skills on or off for this profile.",
    isSet: (p) => p.skills !== undefined,
    value: (p) => gateSummary(p.skills),
  },
  {
    label: "mcp",
    does: "Enables or disables the configured MCP servers.",
    isSet: (p) => Object.keys(p.mcp ?? {}).length > 0,
    value: (p) => {
      const names = Object.keys(p.mcp ?? {});
      const off = names.filter((server) => !mcpServerOn(p.mcp, server)).length;
      return `${names.length - off} on / ${off} off`;
    },
  },
  {
    label: "subagentPreset",
    does: "Picks the subagent roster/preset used for delegated work.",
    isSet: (p) => p.subagentPreset !== undefined,
    value: (p) => p.subagentPreset ?? "",
  },
  {
    label: "prompt",
    does: "Selects a system-prompt preset.",
    isSet: (p) => p.prompt !== undefined,
    value: (p) => p.prompt ?? "",
  },
  {
    label: "inclean.filler",
    does: "Strips filler words from your prose before sending, shrinking input tokens.",
    isSet: (p) => p.inclean?.filler !== undefined,
    value: (p) => onOff(p.inclean?.filler),
  },
  {
    label: "memory.autoCapture",
    does: "Grows your memory store automatically from each session's transcript.",
    isSet: (p) => p.memory?.autoCapture !== undefined,
    value: (p) => onOff(p.memory?.autoCapture),
  },
  {
    label: "memory.dream",
    does: "Runs a background pass that dedupes and reorganizes the memory store.",
    isSet: (p) => p.memory?.dream !== undefined,
    value: (p) => onOff(p.memory?.dream),
  },
  {
    label: "memory.reSearch",
    does: "Re-searches memory after a compaction to re-surface dropped facts.",
    isSet: (p) => p.memory?.reSearch !== undefined,
    value: (p) => onOff(p.memory?.reSearch),
  },
  {
    label: "compaction.autoCompact",
    does: "Automatically compacts the conversation when it grows long.",
    isSet: (p) => p.compaction?.autoCompact !== undefined,
    value: (p) => onOff(p.compaction?.autoCompact),
  },
  {
    label: "compaction.truncateToolResults",
    does: "Shrinks old tool outputs when compacting to reclaim context.",
    isSet: (p) => p.compaction?.truncateToolResults !== undefined,
    value: (p) => onOff(p.compaction?.truncateToolResults),
  },
  {
    label: "compaction.segments",
    does: "Writes per-segment recovery notes when compacting so nothing is lost.",
    isSet: (p) => p.compaction?.segments !== undefined,
    value: (p) => onOff(p.compaction?.segments),
  },
  {
    label: "statusline.tempo",
    does: "Shows the TTFT/tokens-per-second tempo ledger in the status line.",
    isSet: (p) => p.statusline?.tempo !== undefined,
    value: (p) => onOff(p.statusline?.tempo),
  },
  {
    label: "cacheAttribution",
    does: "Attributes prompt-cache breaks so you can see what invalidated the cache.",
    isSet: (p) => p.cacheAttribution !== undefined,
    value: (p) => onOff(p.cacheAttribution),
  },
];

/** Map a profile to the plain-language effect of each setting it explicitly sets. */
export function explainProfile(profile: Profile): ExplainLine[] {
  return EXPLAINERS.filter((explainer) => explainer.isSet(profile)).map((explainer) => ({
    label: explainer.label,
    value: explainer.value(profile),
    does: explainer.does,
  }));
}

/** Render the plain-language rundown of a profile (set settings + a defaults note). */
export function renderExplain(name: string, profile: Profile): string {
  const active = explainProfile(profile);
  const defaults = EXPLAINERS.filter((explainer) => !explainer.isSet(profile));
  const lines: string[] = [`Profile "${name}" — what its settings do for you`, ""];
  if (active.length === 0) {
    lines.push("  (nothing set — this profile uses jardopi defaults for everything)");
  } else {
    lines.push("Active settings");
    for (const line of active) {
      lines.push(`  ${line.label} = ${line.value}`);
      lines.push(`    ${line.does}`);
    }
  }
  if (defaults.length > 0) {
    lines.push("");
    lines.push(`At jardopi defaults: ${defaults.map((explainer) => explainer.label).join(", ")}`);
  }
  return lines.join("\n");
}

/** `/profile explain [name]`: notify the rundown for the named (or active) profile. */
async function explainProfileCommand(name: string, ctx: ExtensionCommandContext): Promise<void> {
  const target = name !== "" ? name : activeProfile(ctx.cwd);
  const profile = readProfile(target);
  if (profile === undefined) {
    ctx.ui.notify(`profile "${target}" is missing or invalid`, "error");
    return;
  }
  ctx.ui.notify(renderExplain(target, profile), "info");
}

export default function (pi: ExtensionAPI): void {
  let warnedUnreadableState = false;
  pi.on("session_start", async (_event, ctx) => {
    seedProfiles();
    if (!warnedUnreadableState && stateUnreadable()) {
      warnedUnreadableState = true;
      ctx.ui.notify(
        "profile: state.json unreadable — keeping last active profile, not resetting to default",
        "warning",
      );
    }
    // Keep Pi's settings-level extension gate in step with the active profile
    // (covers a profile hand-edited between sessions). The loaded extension
    // set only changes on reload, so just point at /reload when it drifted.
    try {
      const changed = await syncExtensionGate(ctx.cwd);
      if (changed) ctx.ui.notify("profile: extension gate updated — /reload to apply", "info");
    } catch {
      // Pi settings unavailable — the gate re-syncs on the next switch
    }
  });

  pi.registerCommand("profile", {
    description:
      "Profiles: /profile opens a picker+editor, /profile <name> switches, /profile preset [name] applies a bundle, /profile explain [name] describes it",
    getArgumentCompletions: (prefix): AutocompleteItem[] | null => {
      const keywords: AutocompleteItem[] = [
        { value: "explain", label: "explain", description: "explain what a profile's settings do" },
        {
          value: "preset",
          label: "preset",
          description: "apply a bundled preset (lean/full/paranoid)",
        },
      ].filter((item) => item.value.startsWith(prefix));
      const names: AutocompleteItem[] = listProfiles()
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({
          value: name,
          label: name,
          description: profileSummary(readProfile(name)),
        }));
      const all = [...keywords, ...names];
      return all.length > 0 ? all : null;
    },
    handler: async (args, ctx): Promise<void> => {
      const trimmed = args.trim();
      const space = trimmed.indexOf(" ");
      const op = space === -1 ? trimmed : trimmed.slice(0, space);
      const rest = space === -1 ? "" : trimmed.slice(space + 1).trim();
      if (op === "explain") {
        await explainProfileCommand(rest, ctx);
        return;
      }
      if (op === "preset") {
        await presetCommand(rest, ctx);
        return;
      }
      if (trimmed !== "") {
        await switchProfile(trimmed, ctx);
        return;
      }
      const menu = buildProfileMenu(ctx.cwd);
      if (menu.items.length === 0) {
        ctx.ui.notify("no profiles found", "warning");
        return;
      }
      const chosen = await pickOverlay(ctx, menu.items, menu.activeIndex);
      if (chosen !== undefined && chosen !== "") await editProfile(chosen, ctx);
    },
  });
}
