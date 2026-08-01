/**
 * sypi-profile — active-context switcher + profile editor (the "home base").
 *
 * Bare `/profile` opens a centered board: every profile with its own stated
 * purpose (or a derived provider hint when it has none), the active one
 * preselected and marked `*`, plus a row
 * that starts a new one. Selecting a profile opens an editor whose rows drill
 * into sub-boards — extensions/skills/mcp/commands on/off, subagent preset,
 * model, effort, permissions ruleset, every profile field, and the
 * duplicate/delete/reset lifecycle — persisted to the profile JSON.
 * Switching profiles reloads so the host re-reads the gate (see
 * `applyActiveProfile`); sypi-profile itself is never gated.
 */
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme, loadSkillsFromDir } from "@synthryn/sypi-coding-agent";
import type {
  AutocompleteItem,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import type { Fg } from "../../core/card.ts";
import type { MouseAwareComponent } from "../../core/tui/board.ts";
import type {
  Profile,
  ProfileField,
  ResolvedProfileField,
  ToggleGate,
} from "../../core/profile.ts";
import { isStaleContextError } from "../../core/stale.ts";
import {
  activeProfile,
  blockDescription,
  DEFAULT_PROFILE,
  describeProfileDiagnostic,
  gateAllows,
  getProfileField,
  incleanFillerEnabled,
  listProfiles,
  profileFieldCatalog,
  profilePath,
  readProfile,
  readProfileReport,
  readState,
  resolveProfileField,
  resolvedProfileDiagnostics,
  setActiveProfile,
  setGateEntry,
  setProfileField,
  writeProfile,
  writeState,
} from "../../core/profile.ts";
import { boardWithSeparator, mountBoard, selectListHitTest } from "../../core/tui/board.ts";
import { boundTheme } from "../../core/tui/span.ts";
import { sypiHome, projectOverrideDir, stateDir } from "../../core/paths.ts";
import { padTo } from "../../core/tui/layout.ts";
import { visibleWidth } from "../../core/width.ts";
import { type FormStep, runForm } from "../../core/tui/form.ts";

const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

export function profileSummary(profile: Profile | undefined): string {
  if (profile === undefined) return "(unreadable)";
  // The profile's own stated purpose beats a derived one — it is what the
  // author wrote for this row, and it is what tells two profiles apart.
  if (profile.description !== undefined && profile.description !== "") return profile.description;
  const parts: string[] = [];
  if (profile.model !== undefined && profile.model !== "") {
    const slash = profile.model.indexOf("/");
    parts.push(slash > 0 ? profile.model.slice(0, slash) : profile.model);
  }
  return parts.length > 0 ? parts.join(" · ") : "(no details)";
}

/**
 * Why a profile did not load, named down to the field, with a count when more
 * than one thing is wrong. Advisory unknown-key notes are left out — they never
 * stop a profile loading, so they are not why this one failed.
 */
export function profileFault(name: string): string {
  const faults = readProfileReport(name).diagnostics.filter((one) => one.issue !== "unknown");
  const [first] = faults;
  if (first === undefined) return "file is missing";
  const where = first.path === "" ? "" : `"${first.path}" `;
  const more = faults.length > 1 ? ` (+${faults.length - 1} more)` : "";
  return `${where}${first.reason}${more}`;
}

export interface ProfileMenu {
  items: SelectItem[];
  /** Index of the active profile in `items`, or -1 when it is not listed. */
  activeIndex: number;
  active: string;
}

export interface ProfileMenuBuildOptions {
  readonly list?: () => string[];
  readonly read?: (name: string) => Profile | undefined;
  readonly now?: () => number;
  readonly onFirstPaint?: (elapsedMs: number) => void;
}

/**
 * Picker row that starts a new profile rather than opening one. The leading `+`
 * is what `profileNameProblem` rejects first, so no profile this command can
 * create ever carries this value.
 */
export const NEW_PROFILE_ROW = "+new";

export function buildProfileMenu(cwd?: string, options: ProfileMenuBuildOptions = {}): ProfileMenu {
  const now = options.now ?? (() => performance.now());
  const started = options.onFirstPaint === undefined ? undefined : now();
  const names = (options.list ?? listProfiles)();
  const active = activeProfile(cwd);
  const items: SelectItem[] = names.map((name) => ({
    value: name,
    label: name === active ? `${name} *` : name,
    description: profileSummary((options.read ?? readProfile)(name)),
  }));
  items.push({
    value: NEW_PROFILE_ROW,
    label: "new profile",
    description: names.length === 0 ? "start your first profile" : "start from the defaults",
  });
  if (started !== undefined) options.onFirstPaint?.(now() - started);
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

/** Legend for both /profile boards — canonical `key action · … · q/esc close`. */
const PROFILE_MENU_LEGEND = "↑↓ move · click/enter open · q/esc close";
const PROFILE_EDITOR_LEGEND = "↑↓ move · click/enter edit · q/esc close";

/**
 * Wrap a picker so the pointer reaches the same rows the keys do: wheel
 * scrolls, hover moves the cursor, a tap selects. `mountBoard`'s `tapSelect`
 * only routes mouse into a component that publishes a `mouseTarget`, and row
 * geometry comes from core's `selectListHitTest` rather than a local guess.
 */
function withMouse(
  list: SelectList,
  items: readonly SelectItem[],
  activeIndex: number,
  done: (value: string | undefined) => void,
): MouseAwareComponent {
  let index = Math.max(0, activeIndex);
  list.onSelectionChange = (item): void => {
    const found = items.indexOf(item);
    if (found >= 0) index = found;
  };
  return {
    render: (width): string[] => list.render(width),
    invalidate: (): void => list.invalidate(),
    handleInput: (data): void => list.handleInput(data),
    mouseTarget: {
      hitTest: (row): number | undefined =>
        selectListHitTest(row, index, items.length, PICKER_MAX_VISIBLE),
      scrollBy: (delta): void => {
        index = Math.max(0, Math.min(index + delta, items.length - 1));
        list.setSelectedIndex(index);
      },
      hover: (at): void => {
        index = at;
        list.setSelectedIndex(at);
      },
      activate: (at): void => {
        const item = items[at];
        if (item !== undefined) done(item.value);
      },
    },
  };
}

/**
 * A centered floating board over one list: title on the frame, legend on the
 * footer, click-to-select alongside the keys. Every drill-down under `/profile`
 * mounts through this, so they share chrome, wording, and input.
 */
async function listBoard(
  ctx: ExtensionCommandContext,
  title: string,
  items: SelectItem[],
  activeIndex = 0,
  legend: string = PROFILE_MENU_LEGEND,
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) =>
      withMouse(
        createProfilePicker(items, activeIndex, getSelectListTheme(), done),
        items,
        activeIndex,
        done,
      ),
    { height: "centered", title, legend: () => [legend], tapSelect: true },
  );
}

/**
 * The profile PICKER as a centered floating board, framed with a title and
 * key legend. Resolves the chosen profile name (Esc -> undefined); degrades
 * to the anchored mount on a host without overlay support.
 */
async function pickProfileBoard(
  ctx: ExtensionCommandContext,
  items: SelectItem[],
  activeIndex: number,
): Promise<string | undefined> {
  return listBoard(ctx, "settings · profiles", items, activeIndex);
}

/**
 * Logical groups for the profile editor board — its display AND keyboard-nav
 * order (the `SelectList` is rebuilt in this order so ↑↓ walks top-to-bottom).
 * A key with no matching row is skipped; any row outside every group falls into
 * a trailing "other" section, so a new editor row never silently vanishes.
 */
const EDITOR_GROUPS: ReadonlyArray<{ readonly title: string; readonly keys: readonly string[] }> = [
  { title: "modules", keys: ["extensions", "skills", "mcp", "commands"] },
  { title: "model & agents", keys: ["model", "effort", "subagentPreset"] },
  { title: "environment", keys: ["permissions", "inclean", "settings"] },
  { title: "profile", keys: ["use", "duplicate", "delete", "reset"] },
];

interface EditorSection {
  readonly title: string;
  readonly rows: SelectItem[];
}

/**
 * Reorder flat editor rows into grouped display/nav order. Matched by
 * value; anything unclaimed by a group is appended under "other" so
 * nothing is dropped.
 */
export function groupEditorRows(rows: readonly SelectItem[]): {
  ordered: SelectItem[];
  sections: EditorSection[];
} {
  const byValue = new Map(rows.map((row) => [row.value, row]));
  const claimed = new Set<string>();
  const sections: EditorSection[] = [];
  for (const group of EDITOR_GROUPS) {
    const groupRows = group.keys.flatMap((key) => {
      const row = byValue.get(key);
      if (row === undefined) return [];
      claimed.add(key);
      return [row];
    });
    if (groupRows.length > 0) sections.push({ title: group.title, rows: groupRows });
  }
  const rest = rows.filter((row) => !claimed.has(row.value));
  if (rest.length > 0) sections.push({ title: "other", rows: rest });
  return { ordered: sections.flatMap((section) => section.rows), sections };
}

/** Display name of an editor row (labels carry a trailing space for the anchored picker). */
function settingName(row: SelectItem): string {
  return row.label.trimEnd();
}

/** Selected-row cursor + its blank counterpart (arrow is glyph-gate legal). */
const CURSOR = "→ ";
const NO_CURSOR = "  ";

/**
 * The profile EDITOR as a centered board: a two-column settings grid, with
 * a `SelectList` owning nav but rendering its own grid instead of default
 * rows. Painting must go through the bound `fg` — a bare `theme.fg` crashes on `this`.
 */
export function createProfileEditorBoard(
  rows: readonly SelectItem[],
  listTheme: SelectListTheme,
  fg: Fg,
  done: (value: string | undefined) => void,
): MouseAwareComponent {
  const { ordered, sections } = groupEditorRows(rows);
  const list = new SelectList([...ordered], PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  const nameCol = Math.max(1, ...ordered.map((row) => visibleWidth(settingName(row))));
  const gap = "  ";
  // Painted line index -> row index. Section titles and spacers occupy lines
  // no row sits on, so a click maps through this rather than through the row
  // count; rebuilt every render because the grid is the only thing that knows.
  let rowAtLine: number[] = [];
  const rowIndex = (value: string | undefined): number =>
    value === undefined
      ? 0
      : Math.max(
          0,
          ordered.findIndex((row) => row.value === value),
        );
  return {
    render(_width: number): string[] {
      const focused = list.getSelectedItem()?.value;
      const lines: string[] = [];
      const map: number[] = [];
      let seen = 0;
      sections.forEach((section, index) => {
        if (index > 0) {
          lines.push("");
          map.push(-1);
        }
        lines.push(fg("dim", section.title));
        map.push(-1);
        for (const row of section.rows) {
          const selected = row.value === focused;
          const namePad = padTo(settingName(row), nameCol);
          const value = row.description ?? "";
          lines.push(
            selected
              ? fg("accent", `${CURSOR}${namePad}${gap}${value}`)
              : `${NO_CURSOR}${namePad}${gap}${fg("dim", value)}`,
          );
          map.push(seen);
          seen += 1;
        }
      });
      rowAtLine = map;
      return lines;
    },
    mouseTarget: {
      hitTest: (line): number | undefined => {
        const at = rowAtLine[line];
        return at === undefined || at < 0 ? undefined : at;
      },
      scrollBy: (delta): void => {
        const next = Math.max(
          0,
          Math.min(rowIndex(list.getSelectedItem()?.value) + delta, ordered.length - 1),
        );
        list.setSelectedIndex(next);
      },
      hover: (at): void => {
        list.setSelectedIndex(at);
      },
      activate: (at): void => {
        const row = ordered[at];
        if (row !== undefined) done(row.value);
      },
    },
    handleInput(data: string): void {
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/**
 * Mount the profile editor board centered and resolve the chosen row key.
 * `fg` is captured inside the mount factory, where the live theme is available.
 */
async function editorBoard(
  ctx: ExtensionCommandContext,
  name: string,
  rows: SelectItem[],
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) =>
      createProfileEditorBoard(rows, getSelectListTheme(), boundTheme(ctx.ui.theme).fg, done),
    {
      height: "centered",
      title: `profile: ${name}`,
      legend: () => [PROFILE_EDITOR_LEGEND],
      tapSelect: true,
    },
  );
}

// ── extension gating ─────────────────────────────────────────────────────────

/**
 * Only product composition may declare an optional extension. This profile
 * domain never scans its checkout to infer a release's optional set.
 */
export function knownExtensions(declared: readonly string[] = []): string[] {
  return [...new Set(declared)].toSorted();
}

function profileExtensionNames(profile: Profile): string[] {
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
async function applyActiveProfile(ctx: ExtensionCommandContext): Promise<void> {
  // reload() tears the session down (session_shutdown fires) and invalidates
  // this ctx — Pi's guard throws on ANY later use. So this await is the last
  // statement here, and every caller treats applyActiveProfile as its final
  // ctx use. reload has no withSession seam (switchSession/newSession/fork
  // do); post-reload work belongs in a session_start (reason "reload")
  // handler. Pattern: core/stale.ts.
  await ctx.reload();
}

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

/** Mirrors Pi's thinking levels for the effort row (no cross-extension import). */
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

/** Effective value plus the layer responsible for it. */
export function profileValueDescription(field: ResolvedProfileField): string {
  const value = field.value === undefined ? "inherited" : fieldValueLabel(field.value);
  return `${value} · ${profileValueSourceLabel(field.source)}`;
}

function profileFieldResolver(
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
function editableProfileFields(): ProfileField[] {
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
function knownPresets(): string[] {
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

function knownRulesets(): string[] {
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

/** Free-text model editor; empty input clears the profile override. */
async function inputField(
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

// ── create / duplicate / delete ──────────────────────────────────────

/** A profile name is a file name: alphanumeric start, then dot/dash/underscore. */
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
const PROFILE_NAME_MAX = 48;

/**
 * Why `raw` cannot name a profile, or undefined when it can. Rejects anything
 * that would escape the profiles directory or collide with a profile that
 * already exists — duplicating onto an existing name re-prompts rather than
 * silently overwriting someone's file.
 */
export function profileNameProblem(raw: string, taken: readonly string[]): string | undefined {
  const name = raw.trim();
  if (name === "") return "give it a name";
  if (name.length > PROFILE_NAME_MAX) return `too long — ${PROFILE_NAME_MAX} characters at most`;
  if (!PROFILE_NAME_PATTERN.test(name)) return "letters, digits, dot, dash and underscore only";
  if (name.includes("..")) return "no two dots in a row";
  if (taken.includes(name)) return `"${name}" already exists — pick another name`;
  return undefined;
}

/**
 * Prompt for a new profile name and write it. `from` copies that profile's
 * body (duplicate); absent starts from an empty body, which is every default.
 * Returns the created name, or undefined when the prompt was cancelled.
 */
async function createProfile(
  ctx: ExtensionCommandContext,
  from?: string,
): Promise<string | undefined> {
  const taken = listProfiles();
  const step: FormStep = {
    kind: "input",
    key: "name",
    title: from === undefined ? "name the new profile" : `duplicate "${from}" as`,
    placeholder: from === undefined ? "a name for this profile" : `${from}-copy`,
    validate: (value) => profileNameProblem(value, taken),
  };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  if (result.aborted) return undefined;
  const name = (result.values["name"] ?? "").trim();
  if (profileNameProblem(name, taken) !== undefined) return undefined;
  const source = from === undefined ? undefined : readProfile(from);
  if (from !== undefined && source === undefined) {
    ctx.ui.notify(`profile: cannot duplicate "${from}" - ${profileFault(from)}`, "error");
    return undefined;
  }
  const body: Omit<Profile, "name"> = source === undefined ? {} : stripName(source);
  writeProfile({ name, ...body });
  ctx.ui.notify(
    from === undefined
      ? `profile: created "${name}"`
      : `profile: duplicated "${from}" to "${name}"`,
    "info",
  );
  return name;
}

/** A profile body without its file-derived name (the name is the file, never the content). */
function stripName(profile: Profile): Omit<Profile, "name"> {
  const { name: _name, ...body } = profile;
  return body;
}

/**
 * The outcome of a delete: whether the file went, and whether the active
 * profile moved as a result (which the caller must re-apply).
 */
export interface DeleteOutcome {
  readonly deleted: boolean;
  readonly switchedTo?: string;
}

/**
 * Delete a profile, backing the file up first. Two cases have defined answers
 * rather than a crash: the LAST profile is refused (nothing would remain to
 * load), and the ACTIVE profile is allowed but hands the session to the next
 * remaining profile before its file goes.
 */
async function deleteProfile(name: string, ctx: ExtensionCommandContext): Promise<DeleteOutcome> {
  const names = listProfiles();
  if (!names.includes(name)) {
    ctx.ui.notify(`profile: "${name}" does not exist — nothing to delete`, "warning");
    return { deleted: false };
  }
  const remaining = names.filter((other) => other !== name);
  if (remaining.length === 0) {
    ctx.ui.notify("profile: cannot delete the last profile — create another one first", "warning");
    return { deleted: false };
  }
  const wasActive = name === activeProfile(ctx.cwd);
  const successor = remaining[0];
  const confirmed = await ctx.ui.confirm(
    `Delete profile "${name}"?`,
    wasActive
      ? `It is the active profile, so the session switches to "${successor}" and reloads. The file is first moved to a timestamped .bak sibling — nothing is lost.`
      : `The file is first moved to a timestamped .bak sibling — nothing is lost.`,
  );
  if (!confirmed) return { deleted: false };

  const target = profilePath(name);
  const backup = `${target}.bak-${backupStamp(new Date())}`;
  renameSync(target, backup);
  ctx.ui.notify(`profile: deleted "${name}" — backed up to ${backup}`, "info");
  if (!wasActive || successor === undefined) return { deleted: true };
  // The state still names a profile whose file just went; point it somewhere
  // real before anything reads it again.
  setActiveProfile(successor);
  ctx.ui.notify(`profile: ${successor}`, "info");
  // A project pin outranks state.json, so a pin naming the deleted profile
  // still wins — say so rather than letting the next session fall back silently.
  if (activeProfile(ctx.cwd) === name) {
    ctx.ui.notify(
      `profile: this project still pins "${name}" — edit .sypi/profile to change it`,
      "warning",
    );
  }
  return { deleted: true, switchedTo: successor };
}

// ── reset to defaults ────────────────────────────────────────────────

type ResetDomain = "roster" | "rulesets" | "profile";

function isResetDomain(value: string): value is ResetDomain {
  return value === "roster" || value === "rulesets" || value === "profile";
}

/**
 * On-disk target for a reset domain, mirroring where the roster/ruleset
 * extensions seed their own state (they can't be imported directly).
 * Uses `sypiHome()`, not `stateDir`, so probing never creates the dir.
 */
function resetTarget(domain: ResetDomain, name: string): string {
  switch (domain) {
    case "roster":
      return join(sypiHome(), "subagents", "roster");
    case "rulesets":
      return join(sypiHome(), "permissions");
    case "profile":
      return profilePath(name);
  }
}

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
 * Reset one domain: back up its on-disk target (rename, never delete), then
 * restore defaults. Only the profile domain re-seeds immediately (owned
 * here); roster/rulesets wait for their own extension's next session_start.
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
 * The "reset to defaults" editor row: pick a domain, confirm, back up +
 * restore. Returns whether the profile JSON was rewritten, so the editor
 * knows to re-apply on close.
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

// ── all settings (driven by the field registry) ──────────────────────

const FIELD_BOARD_LEGEND = "↑↓ move · click/enter set · q/esc back";

/** How a field's current value reads on a board row. */
export function fieldValueLabel(value: unknown): string {
  if (value === undefined) return "(default)";
  if (Array.isArray(value)) return value.length === 0 ? "(empty)" : value.join(", ");
  if (typeof value === "object" && value !== null) return "(set — edit in the JSON)";
  return String(value);
}

/** Rows for one block's fields: leaf name against its current value. */
export function fieldRows(
  profile: Profile,
  fields: readonly ProfileField[],
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField = (path) => ({
    value: getProfileField(profile, path),
    source: getProfileField(profile, path) === undefined ? "default" : "profile",
  }),
): SelectItem[] {
  return fields.map((field) => ({
    value: field.path,
    label: field.leaf,
    description: profileValueDescription(valueOf(field.path)),
  }));
}

/** Rows for the block list: one per registry block, with source counts. */
export function blockRows(
  profile: Profile,
  fields: readonly ProfileField[],
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField = (path) => ({
    value: getProfileField(profile, path),
    source: getProfileField(profile, path) === undefined ? "default" : "profile",
  }),
): SelectItem[] {
  const blocks = [...new Set(fields.map((field) => field.block))];
  return blocks.map((block) => {
    const own = fields.filter((field) => field.block === block);
    const sources = own.map((field) => valueOf(field.path).source);
    const profileCount = sources.filter((source) => source === "profile").length;
    const projectCount = sources.filter((source) => source === "project").length;
    const inherited = sources.length - profileCount - projectCount;
    const parts: string[] = [];
    if (profileCount > 0) parts.push(`${profileCount} profile`);
    if (projectCount > 0) parts.push(`${projectCount} project`);
    if (inherited > 0) parts.push(`${inherited} inherited`);
    return {
      value: block,
      label: block,
      description: `${parts.join(" · ")} — ${blockDescription(block)}`,
    };
  });
}

/** Parse a typed field value from free text; undefined clears the field. */
function parseFieldValue(field: ProfileField, raw: string): unknown {
  const text = raw.trim();
  if (text === "") return undefined;
  if (field.kind === "number") return Number(text);
  if (field.kind === "stringList") {
    return text
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
  }
  return text;
}

/** Edit one boolean field through a three-way pick (the default is a real choice). */
async function editBooleanField(
  name: string,
  field: ProfileField,
  ctx: ExtensionCommandContext,
  current: unknown,
): Promise<boolean> {
  const items: SelectItem[] = [
    { value: "", label: "(default)", description: "leave it unset" },
    { value: "true", label: "on", description: field.description },
    { value: "false", label: "off", description: field.description },
  ];
  const index = current === true ? 1 : current === false ? 2 : 0;
  const chosen = await listBoard(ctx, field.path, items, index, FIELD_BOARD_LEGEND);
  if (chosen === undefined) return false;
  updateProfile(name, (profile) =>
    setProfileField(profile, field.path, chosen === "" ? undefined : chosen === "true"),
  );
  return true;
}

/** Edit one text/number/list field through a centered input; empty clears it. */
async function editTextField(
  name: string,
  field: ProfileField,
  ctx: ExtensionCommandContext,
  current: unknown,
): Promise<boolean> {
  const step: FormStep = {
    kind: "input",
    key: "value",
    title: field.path,
    placeholder:
      current === undefined ? field.description : `${fieldValueLabel(current)} — empty clears it`,
    validate: (value) =>
      field.kind === "number" && value.trim() !== "" && !Number.isFinite(Number(value.trim()))
        ? "a number, or empty to clear it"
        : undefined,
  };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  if (result.aborted) return false;
  updateProfile(name, (profile) =>
    setProfileField(profile, field.path, parseFieldValue(field, result.values["value"] ?? "")),
  );
  return true;
}

/** One block's field board, reopening until Esc. Returns whether anything was written. */
async function blockBoard(
  name: string,
  block: string,
  ctx: ExtensionCommandContext,
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField,
): Promise<boolean> {
  const fields = profileFieldCatalog().filter((field) => field.block === block);
  let dirty = false;
  let index = 0;
  for (;;) {
    const profile = readProfile(name);
    if (profile === undefined) return dirty;
    const rows = fieldRows(profile, fields, valueOf);
    const chosen = await listBoard(ctx, `${name} · ${block}`, rows, index, FIELD_BOARD_LEGEND);
    if (chosen === undefined) return dirty;
    index = Math.max(
      0,
      rows.findIndex((row) => row.value === chosen),
    );
    const field = fields.find((entry) => entry.path === chosen);
    if (field === undefined) continue;
    if (field.kind === "opaque") {
      ctx.ui.notify(
        `profile: "${field.path}" has no simple value — edit sypi/profiles/${name}.json`,
        "info",
      );
      continue;
    }
    const current = getProfileField(profile, field.path);
    dirty =
      (field.kind === "boolean"
        ? await editBooleanField(name, field, ctx, current)
        : await editTextField(name, field, ctx, current)) || dirty;
  }
}

/** The "all settings" drill-down: every registry block, then its fields. */
async function settingsBoard(name: string, ctx: ExtensionCommandContext): Promise<boolean> {
  const fields = editableProfileFields();
  const valueOf = profileFieldResolver(name, ctx);
  let dirty = false;
  let index = 0;
  for (;;) {
    const profile = readProfile(name);
    if (profile === undefined) return dirty;
    const rows = blockRows(profile, fields, valueOf);
    const chosen = await listBoard(ctx, `settings: ${name}`, rows, index);
    if (chosen === undefined) return dirty;
    index = Math.max(
      0,
      rows.findIndex((row) => row.value === chosen),
    );
    dirty = (await blockBoard(name, chosen, ctx, valueOf)) || dirty;
  }
}

// ── command hide / rename / alias ────────────────────────────────────

/** A command name, a rename target, and an alias are all invoked after a slash. */
const COMMAND_NAME_PATTERN = /^[a-z0-9][a-z0-9:._-]*$/i;

/** This profile's command rules, patched and written back through one seam. */
type CommandRuleBlock = NonNullable<Profile["commands"]>;

function patchCommandRules(
  name: string,
  patch: (rules: CommandRuleBlock) => CommandRuleBlock,
): void {
  updateProfile(name, (profile) => {
    const next = patch(profile.commands ?? {});
    const empty =
      (next.hidden?.length ?? 0) === 0 &&
      (next.disabled?.length ?? 0) === 0 &&
      Object.keys(next.rename ?? {}).length === 0 &&
      Object.keys(next.alias ?? {}).length === 0;
    // A rule block emptied back out is dropped, so the file never carries `{}`.
    return setProfileField(profile, "commands", empty ? undefined : next);
  });
}

/**
 * Every command the editor may act on: what the host reports plus anything the
 * profile already names. A hidden command is gone from the host's list, so
 * without the second half it could never be un-hidden from here.
 */
export function editableCommandNames(profile: Profile, registered: readonly string[]): string[] {
  const names = new Set(registered);
  for (const hidden of profile.commands?.hidden ?? []) names.add(hidden);
  for (const disabled of profile.commands?.disabled ?? []) names.add(disabled);
  for (const from of Object.keys(profile.commands?.rename ?? {})) names.add(from);
  return [...names].toSorted();
}

/** What this profile does to one command, for its board row. */
export function commandState(profile: Profile, command: string): string {
  const rules = profile.commands;
  if (rules?.hidden?.includes(command) === true) return "hidden";
  if (rules?.disabled?.includes(command) === true) return "disabled";
  const parts: string[] = [];
  const renamed = rules?.rename?.[command];
  if (renamed !== undefined) parts.push(`renamed to /${renamed}`);
  const aliases = Object.entries(rules?.alias ?? {})
    .filter(([, target]) => target === command)
    .map(([alias]) => `/${alias}`);
  if (aliases.length > 0) parts.push(`also ${aliases.join(" ")}`);
  return parts.length > 0 ? parts.join(" · ") : "on";
}

/** Prompt for a name a command answers to; undefined when cancelled or unchanged. */
async function askCommandName(
  ctx: ExtensionCommandContext,
  title: string,
  placeholder: string,
  taken: readonly string[],
): Promise<string | undefined> {
  const step: FormStep = {
    kind: "input",
    key: "name",
    title,
    placeholder,
    validate: (value) => {
      const text = value.trim();
      if (text === "") return undefined; // empty is the documented "clear it"
      if (!COMMAND_NAME_PATTERN.test(text)) return "letters, digits, colon, dot, dash, underscore";
      return taken.includes(text) ? `/${text} is already a command` : undefined;
    },
  };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  return result.aborted ? undefined : (result.values["name"] ?? "").trim();
}

/** The per-command action board: hide/show, rename, alias. Returns dirty. */
async function commandActions(
  name: string,
  command: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
): Promise<boolean> {
  const profile = readProfile(name);
  if (profile === undefined) return false;
  const hidden = profile.commands?.hidden?.includes(command) === true;
  const disabled = profile.commands?.disabled?.includes(command) === true;
  const renamed = profile.commands?.rename?.[command];
  const aliases = Object.entries(profile.commands?.alias ?? {}).filter(
    ([, target]) => target === command,
  );
  const items: SelectItem[] = [
    hidden
      ? { value: "show", label: "show", description: "list it again" }
      : { value: "hide", label: "hide", description: "drop it from the menu and the model" },
    disabled
      ? { value: "enable", label: "enable", description: "let it run again" }
      : { value: "disable", label: "disable", description: "keep it listed but refuse it" },
    {
      value: "rename",
      label: "rename",
      description: renamed === undefined ? "give it another name" : `now /${renamed}`,
    },
    { value: "alias", label: "add alias", description: "another name reaching this command" },
  ];
  if (aliases.length > 0) {
    items.push({
      value: "clear-aliases",
      label: "drop aliases",
      description: aliases.map(([alias]) => `/${alias}`).join(" "),
    });
  }
  const chosen = await listBoard(ctx, `/${command}`, items, 0, FIELD_BOARD_LEGEND);
  if (chosen === undefined) return false;
  switch (chosen) {
    case "hide":
      patchCommandRules(name, (rules) => ({
        ...rules,
        hidden: [...new Set([...(rules.hidden ?? []), command])].toSorted(),
      }));
      return true;
    case "show":
      patchCommandRules(name, (rules) => ({
        ...rules,
        hidden: (rules.hidden ?? []).filter((entry) => entry !== command),
      }));
      return true;
    case "disable":
      patchCommandRules(name, (rules) => ({
        ...rules,
        disabled: [...new Set([...(rules.disabled ?? []), command])].toSorted(),
      }));
      return true;
    case "enable":
      patchCommandRules(name, (rules) => ({
        ...rules,
        disabled: (rules.disabled ?? []).filter((entry) => entry !== command),
      }));
      return true;
    case "rename": {
      const to = await askCommandName(
        ctx,
        `rename /${command}`,
        renamed ?? "the name to invoke it by — empty restores it",
        registered.filter((entry) => entry !== command),
      );
      if (to === undefined) return false;
      patchCommandRules(name, (rules) => {
        const rename = { ...rules.rename };
        if (to === "") delete rename[command];
        else rename[command] = to;
        return { ...rules, rename };
      });
      return true;
    }
    case "alias": {
      const alias = await askCommandName(
        ctx,
        `alias for /${command}`,
        "the extra name",
        registered,
      );
      if (alias === undefined || alias === "") return false;
      patchCommandRules(name, (rules) => ({
        ...rules,
        alias: { ...rules.alias, [alias]: command },
      }));
      return true;
    }
    case "clear-aliases":
      patchCommandRules(name, (rules) => ({
        ...rules,
        alias: Object.fromEntries(
          Object.entries(rules.alias ?? {}).filter(([, target]) => target !== command),
        ),
      }));
      return true;
    default:
      return false;
  }
}

/** The commands board: every command against what this profile does to it. */
async function commandsBoard(
  name: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
): Promise<boolean> {
  let dirty = false;
  let index = 0;
  for (;;) {
    const profile = readProfile(name);
    if (profile === undefined) return dirty;
    const names = editableCommandNames(profile, registered);
    if (names.length === 0) {
      ctx.ui.notify("profile: no commands are registered yet — nothing to hide or rename", "info");
      return dirty;
    }
    const rows: SelectItem[] = names.map((command) => ({
      value: command,
      label: `/${command}`,
      description: commandState(profile, command),
    }));
    const chosen = await listBoard(ctx, `commands: ${name}`, rows, index);
    if (chosen === undefined) return dirty;
    index = Math.max(
      0,
      rows.findIndex((row) => row.value === chosen),
    );
    dirty = (await commandActions(name, chosen, ctx, names)) || dirty;
  }
}

/** Run one editor row's sub-picker; returns whether the profile was written. */
async function editDomain(
  name: string,
  key: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
  inventory: ProfileEditorInventory,
): Promise<boolean> {
  const profile = readProfile(name);
  if (profile === undefined) return false;
  switch (key) {
    case "settings":
      return settingsBoard(name, ctx);
    case "commands":
      return commandsBoard(name, ctx, registered);
    case "extensions":
      return toggleLoop(
        ctx,
        () =>
          gateItems(
            profileExtensionNames(readProfile(name) ?? { name }).filter(
              (ext) => ext !== "sypi-profile",
            ),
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
        () => gateItems(inventory.skills(), readProfile(name)?.skills),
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
          `no MCP servers configured — add "mcp" entries to sypi/profiles/${name}.json (see /mcp)`,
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
    case "inclean":
      return pickIncleanFiller(ctx, name, incleanFillerEnabled(profile));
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
async function editProfile(
  name: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
): Promise<void> {
  let current = name;
  let dirty = false;
  const inventory = createProfileEditorInventory(ctx.cwd, ctx.isProjectTrusted());
  for (;;) {
    const profile = readProfile(current);
    if (profile === undefined) {
      ctx.ui.notify(`profile: cannot open "${current}" - ${profileFault(current)}`, "error");
      break;
    }
    const rows = buildEditorRows(
      profile,
      {
        extensions: profileExtensionNames(profile),
      },
      profileFieldResolver(current, ctx),
    );
    const chosen = await editorBoard(ctx, current, rows);
    if (chosen === undefined) break;
    if (chosen === "use") {
      await switchProfile(current, ctx);
      return;
    }
    if (chosen === "duplicate") {
      // Editing continues on the copy: duplicating is how you start from
      // something that works, and the next edit is meant for the new one.
      const copy = await createProfile(ctx, current);
      if (copy !== undefined) current = copy;
      continue;
    }
    if (chosen === "delete") {
      const outcome = await deleteProfile(current, ctx);
      if (!outcome.deleted) continue;
      if (outcome.switchedTo !== undefined) await applyActiveProfile(ctx);
      return;
    }
    dirty = (await editDomain(current, chosen, ctx, registered, inventory)) || dirty;
  }
  if (dirty && current === activeProfile(ctx.cwd)) await applyActiveProfile(ctx);
}

/**
 * First-run profiles, seeded on session start. Four opinions rather than one
 * default and a manual: two say where you are working, two say what class of
 * model you are working with. Each sets only the fields its opinion actually
 * changes — everything else falls to its default, so switching profiles moves
 * a handful of behaviours rather than an unreadable wall of them.
 */
const SEED_PROFILES: Record<string, Omit<Profile, "name">> = {
  // Your own machine, your own repos: convenience on, nothing held back.
  personal: {
    description: "your own machine - loose permissions, memory learns as you go",
    permissions: "personal",
    memory: { autoCapture: true, reSearch: true },
    statusline: { contextMeter: true, usageLimit: true },
    osc: { hyperlinks: true, marks: true },
  },
  // Someone else's codebase. Nothing about it is captured, nothing about it is
  // trusted by default, and every guard is tighter than the standing default.
  work: {
    description: "someone else's codebase - guarded, nothing captured, nothing auto-trusted",
    permissions: "work",
    memory: { autoCapture: false, dream: false, reSearch: false },
    approval: { posture: "suggest" },
    sandbox: { mode: "shadow", approval: "on-request" },
    scope: { maxFiles: 3, maxLines: 80 },
    verify: { diagnosticsOnEdit: true },
    drift: { detourThreshold: 8 },
    statusline: { contextMeter: true, egress: true },
  },
  // A top-tier model: it plans well and holds a long context, so give it room
  // and stop interrupting it. The guards that stay on are the ones that check
  // outcomes rather than the ones that second-guess intent.
  frontier: {
    description: "a top-tier model - long leash, wide changes, fewer interruptions",
    effort: "high",
    compaction: { autoCompact: true, segments: true, threshold: 0.85, maxToolResultChars: 24_000 },
    budget: { compactAtPressure: 0.94 },
    memory: { autoCapture: true, dream: true, reSearch: true },
    drift: { detour: false },
    scope: { maxFiles: 12, maxLines: 600 },
    verify: { doneGate: true, receipt: true },
    survey: { tokenCap: 2_000 },
    statusline: { contextMeter: true, tempo: true, usageLimit: true },
  },
  // A small or cheap model: a narrow context to protect, prose that rambles,
  // and claims that need checking. Every extra model call is off; every
  // deterministic check is on.
  economy: {
    description: "a small or cheap model - tight context, tight scope, every claim checked",
    effort: "low",
    compaction: {
      autoCompact: true,
      truncateToolResults: true,
      threshold: 0.7,
      maxToolResultChars: 4_000,
    },
    budget: { compactAtPressure: 0.75, announceCache: "never" },
    memory: { autoCapture: false, dream: false },
    drift: { classifier: false, detourThreshold: 8 },
    scope: { maxFiles: 2, maxLines: 60 },
    verify: { doneGate: true, testOnNonzero: true, diagnosticsOnEdit: true },
    plan: { minSteps: 5 },
    survey: { tokenCap: 300 },
    outclean: { prose: true },
  },
};

/** The profiles a fresh install gets, in the order they are declared above. */
export const SHIPPED_PROFILES: readonly string[] = Object.keys(SEED_PROFILES);

/**
 * Write the seed profiles + active-profile state on first run. Idempotent
 * and never destructive: an existing profile file or state.json is left
 * untouched, so a user's edits always win.
 */
export function seedProfiles(): void {
  for (const [name, body] of Object.entries(SEED_PROFILES)) {
    if (existsSync(profilePath(name))) continue;
    writeProfile({ name, ...body });
  }
  retireLegacyPresets();
  // Set the active profile only on a GENUINE first run: activeProfile unset AND
  // no state.json on disk. A present-but-unreadable state.json (torn write,
  // corruption) must never be "seeded" over — that would cause a silent
  // work→default profile switch. Core's readState keeps a last-known-good
  // cache for transient failures; here we just refuse to write the default
  // when a state file exists that we couldn't read.
  if (readState().activeProfile === undefined && !existsSync(join(sypiHome(), "state.json"))) {
    writeState({ activeProfile: DEFAULT_PROFILE });
  }
}

/** True when state.json exists on disk but yielded no active profile — the
 *  corrupt-state case seedProfiles refuses to clobber; the caller
 *  surfaces it once per session. */
export function stateUnreadable(): boolean {
  return readState().activeProfile === undefined && existsSync(join(sypiHome(), "state.json"));
}

// ── legacy preset retirement ─────────────────────────────────────────

/**
 * Retired preset bundles, kept only so `retireLegacyPresets` can recognize a
 * pristine (never-edited) copy of `lean`/`full`/`paranoid` on disk and
 * remove it. A user-edited copy is left in place and stays selectable via
 * `/profile <name>`.
 */
const RETIRED_PRESETS: Record<string, Omit<Profile, "name">> = {
  lean: {
    effort: "low",
    compaction: { autoCompact: true, truncateToolResults: true },
    inclean: { filler: true },
  },
  full: {
    effort: "high",
    memory: { autoCapture: true, dream: true, reSearch: true },
    compaction: { autoCompact: true, segments: true },
    statusline: { tempo: true },
  },
  paranoid: {
    effort: "medium",
    memory: { autoCapture: false, dream: false, reSearch: false },
    compaction: { autoCompact: false, truncateToolResults: false },
    statusline: { tempo: true },
  },
};

/**
 * Bundled body for a profile name: a retired preset's pristine body, else a
 * seed, else empty (a plain custom profile resets to pure defaults).
 */
export function bundledProfileBody(name: string): Omit<Profile, "name"> {
  return RETIRED_PRESETS[name] ?? SEED_PROFILES[name] ?? {};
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
 * Retired-seed migration: delete a retired preset file only when its bytes
 * still exactly match the pristine bundle (never-clobber); a user-edited
 * copy is left untouched as a normal, selectable profile.
 */
export function retireLegacyPresets(): void {
  for (const [name, body] of Object.entries(RETIRED_PRESETS)) {
    const existing = readProfile(name);
    if (existing === undefined) continue; // absent or malformed — nothing to retire
    const pristine: Profile = { name, ...body };
    if (canonicalJson(existing) === canonicalJson(pristine)) {
      unlinkSync(profilePath(name));
    }
  }
}

/** Diagnostics shown at a time, so a badly broken file reports rather than floods. */
const STARTUP_DIAGNOSTIC_LIMIT = 5;

/**
 * Report what is wrong with the profile layers this session resolved, one
 * notice per fault. A rejected value is an `error` (that setting is not in
 * effect); an unrecognized key is a `warning` (it loaded, it just does nothing).
 */
export function reportProfileDiagnostics(
  notify: (message: string, level: "info" | "warning" | "error") => void,
  cwd: string,
): void {
  const diagnostics = resolvedProfileDiagnostics(cwd);
  for (const diagnostic of diagnostics.slice(0, STARTUP_DIAGNOSTIC_LIMIT)) {
    const level = diagnostic.issue === "unknown" ? "warning" : "error";
    notify(`profile: ${describeProfileDiagnostic(diagnostic)}`, level);
  }
  const hidden = diagnostics.length - STARTUP_DIAGNOSTIC_LIMIT;
  if (hidden > 0) {
    notify(`profile: ${hidden} more problems in this profile - open /profile`, "warning");
  }
}

export default function (pi: ExtensionAPI): void {
  let warnedUnreadableState = false;
  let reportedDiagnostics = false;
  pi.on("session_start", async (_event, ctx) => {
    // Defer seeding a tick past first paint; it is not needed for the first
    // turn, and the tick preserves the original ordering.
    setTimeout(() => {
      // Seeding can end in a reload, which invalidates this captured ctx before
      // the tick runs - and every read of it throws, taking the process with it.
      // The replacement session fires its own session_start, so bailing here
      // loses nothing; the flags stay unset so it reports there instead.
      try {
        seedProfiles();
        if (!warnedUnreadableState && stateUnreadable()) {
          ctx.ui.notify(
            "profile: state.json unreadable — keeping last active profile, not resetting to default",
            "warning",
          );
          warnedUnreadableState = true;
        }
        // After seeding, so a genuine first run has a profile to diagnose.
        if (!reportedDiagnostics) {
          reportProfileDiagnostics((message, level) => ctx.ui.notify(message, level), ctx.cwd);
          reportedDiagnostics = true;
        }
      } catch (error) {
        if (!isStaleContextError(error)) throw error;
      }
    }, 0);
  });

  pi.registerCommand("profile", {
    description: "Open Settings Profiles, or switch directly with /profile <name>",
    getArgumentCompletions: (prefix): AutocompleteItem[] | null => {
      const names: AutocompleteItem[] = listProfiles()
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({
          value: name,
          label: name,
          description: profileSummary(readProfile(name)),
        }));
      return names.length > 0 ? names : null;
    },
    handler: async (args, ctx): Promise<void> => {
      const trimmed = args.trim();
      if (trimmed !== "") {
        await switchProfile(trimmed, ctx);
        return;
      }
      const registered = pi.getCommands().map((command) => command.name);
      const menu = buildProfileMenu(ctx.cwd);
      const chosen = await pickProfileBoard(ctx, menu.items, menu.activeIndex);
      if (chosen === undefined || chosen === "") return;
      // No profiles yet is not an error — the picker's one row starts the first.
      const opened = chosen === NEW_PROFILE_ROW ? await createProfile(ctx) : chosen;
      if (opened !== undefined) await editProfile(opened, ctx, registered);
    },
  });
}
