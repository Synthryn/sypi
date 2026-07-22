/**
 * jardopi-skills — Pi-NATIVE skills, pinned to the two jardopi roots.
 *
 * Architecture: instead of running a parallel SKILL.md loader,
 * this extension points Pi's OWN skills machinery at the jardopi roots. The
 * `resources_discover` hook hands Pi the SKILL.md file paths of every ENABLED
 * skill under the user root `~/.pi/agent/jardopi/skills/` and the project
 * override `.pi/jardopi/skills/` (trusted projects only; project wins name
 * collisions). Pi's native
 * `loadSkills` then loads/validates them, `formatSkillsForPrompt` puts them in
 * the system prompt (excluding `disable-model-invocation` skills), and the
 * native `/skill:<name>` command invokes them. Enumeration here also uses Pi's
 * native `loadSkillsFromDir` — there is no jardopi-side SKILL.md parser.
 *
 * `/skills` command: bare lists every skill (name, description, source, on/off,
 * trust, manual-invocation flag); `enable|disable <name>` persists a per-skill
 * toggle (Pi has no per-skill switch) and is enforced by filtering the paths
 * handed to Pi; `on|off` is the global switch, written to Pi's native
 * `enableSkillCommands` setting.
 *
 * Per-profile gating: the toggle set keys off the ACTIVE profile — it
 * lives in the profile JSON's `skills` field (`enabled` whitelist or `disabled`
 * subtraction, core `ToggleGate` semantics) and is edited here and by the
 * `/profile` editor. `profile.skills` is the single source of truth:
 * the legacy global `~/.pi/agent/jardopi/skills.json` disabled list is only a
 * one-time migration source, folded into a profile's `skills` field the FIRST
 * time that profile is read (not only the first time it's toggled) — after
 * which the legacy file is renamed to `skills.json.migrated` and never
 * consulted again. A profile with its own `skills` field (migrated or
 * hand-written) is never overridden by the legacy file. No profile file at
 * all (rare — every install seeds one) still falls back to the legacy list
 * directly.
 *
 * `/skills` picker: bare, with an interactive UI, opens a toggle picker
 * styled like `/profile`/`/effort` — one row per skill, Enter toggles it
 * enabled/disabled for the ACTIVE profile and reopens the (updated) picker so
 * several skills can be flipped before Esc closes it and a single `/reload`
 * applies the batch (mirrors `jardopi-profile`'s toggleLoop; not imported,
 * L1 — each extension owns its own copy). `on|off`, `enable|disable <name>`,
 * and the headless (`!ctx.hasUI`) text listing are unchanged fast-paths.
 *
 * Isolation — still required, verified against Pi dist: Pi's package
 * manager auto-discovers `.agents/skills/` (cwd + ancestors) and `.pi/skills/`
 * in TRUSTED projects, gated only by the repo's own `.pi/settings.json`
 * override patterns — global settings cannot disable project-scope discovery,
 * so a cloned repo could still drop a SKILL.md into Pi's prompt. The project
 * root `.pi/jardopi/skills/` is itself TRUST-GATED: every surface skips it
 * unless `ctx.isProjectTrusted()`, so an untrusted clone cannot inject skills
 * through the jardopi override path either. Three hooks close the native
 * surfaces: (1) `before_agent_start` replaces any `<available_skills>` block
 * with one rebuilt (via native `formatSkillsForPrompt`) from enabled
 * jardopi-root skills only; (2) the `input` hook (Pi emits `input` BEFORE its
 * `_expandSkillCommand` runs) expands `/skill:<name>` itself from the verified
 * jardopi file — never Pi's name lookup, which a repo skill of the same name
 * would shadow (auto-discovered paths precede extension paths in Pi's loader) —
 * and declines every other `/skill:` invocation; (3) the `input` hook does NOT
 * cover Pi's `steer()`/`followUp()` (they call `_expandSkillCommand` directly,
 * reached from interactive compaction-queue flushes and RPC steer/follow_up),
 * so a `context` hook — fired before EVERY LLM call, and allowed to replace
 * messages — strips any expanded `<skill location=...>` block in a user
 * message whose location is outside the jardopi roots before the model sees
 * it.
 */
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  formatSkillsForPrompt,
  getSelectListTheme,
  loadSkillsFromDir,
  SettingsManager,
  stripFrontmatter,
} from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionCommandContext, Skill } from "@earendil-works/pi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import type { Profile, ToggleGate } from "../../core/index.ts";
import {
  activeProfile,
  agentDir,
  clampLines,
  gateAllows,
  jardopiHome,
  mountBoard,
  pickValue,
  projectOverrideDir,
  readProfile,
  setGateEntry,
  stateDir,
  writeProfile,
} from "../../core/index.ts";
import { type FormStep, runForm } from "../../core/tui/form.ts";
import type { DiscoveredSkill } from "./install.ts";
import {
  cloneRepo,
  discoverSkills,
  expandHome,
  installPreview,
  installSkill,
  parseGitHubUrl,
  readOrigins,
  recordOrigin,
  sanitizeSkillName,
  searchGitHub,
} from "./install.ts";

interface JardopiSkill {
  skill: Skill;
  source: "user" | "project";
}

/** LEGACY per-skill disable list, persisted in jardopi global state (L3). */
function togglePath(): string {
  return join(jardopiHome(), "skills.json");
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

function writeDisabled(disabled: Set<string>): void {
  stateDir("."); // ensure jardopi home exists
  writeFileSync(
    togglePath(),
    `${JSON.stringify({ disabled: [...disabled].toSorted() }, null, 2)}\n`,
  );
}

/** Marks the legacy list reconciled: renamed, never deleted outright. */
function migratedTogglePath(): string {
  return `${togglePath()}.migrated`;
}

/**
 * One-time, no-clobber migration off the legacy global skills.json: a
 * profile with no `skills` field yet, read while an un-reconciled legacy list
 * exists, has that list folded into its `skills` field and written back; the
 * legacy file is then renamed to `skills.json.migrated` so it is never
 * consulted again for ANY profile. A profile that already has a `skills`
 * field — migrated or hand-edited — is returned unchanged, so a later
 * hand-edit is never clobbered back from the (by then reconciled) legacy file.
 */
function migrateLegacyToggle(profile: Profile): Profile {
  if (profile.skills !== undefined) return profile;
  if (!existsSync(togglePath())) return profile;
  const migrated: Profile = { ...profile, skills: { disabled: [...readDisabled()].toSorted() } };
  writeProfile(migrated);
  try {
    renameSync(togglePath(), migratedTogglePath());
  } catch {
    // best effort — the profile write already reconciled the gate for reads
  }
  return migrated;
}

/**
 * The effective per-skill gate: the ACTIVE profile's `skills`
 * field is the single source of truth, migrating the legacy global
 * skills.json disabled list into it on first read. Only when no profile file
 * exists at all does the legacy list still apply directly.
 */
function skillGate(cwd: string): ToggleGate {
  const profile = readProfile(activeProfile(cwd));
  if (profile !== undefined) return migrateLegacyToggle(profile).skills ?? {};
  return { disabled: [...readDisabled()].toSorted() };
}

/**
 * The global on/off switch IS Pi's native `enableSkillCommands` setting.
 * Read from GLOBAL settings only — a repo's `.pi/settings.json` must not be
 * able to re-enable skills the user switched off.
 */
function skillsGloballyOn(cwd: string): boolean {
  return SettingsManager.create(cwd, agentDir()).getGlobalSettings().enableSkillCommands ?? true;
}

/**
 * The only two skill roots jardopi ever surfaces; project override listed
 * first so it wins. The project root is TRUST-GATED: an untrusted clone's
 * `.pi/jardopi/skills/` must never be read, listed, prompted, or expanded.
 */
function jardopiRoots(
  cwd: string,
  projectTrusted: boolean,
): Array<{ dir: string; source: JardopiSkill["source"] }> {
  const roots: Array<{ dir: string; source: JardopiSkill["source"] }> = [];
  const override = projectOverrideDir(cwd);
  if (projectTrusted && override !== undefined) {
    roots.push({ dir: join(override, "skills"), source: "project" });
  }
  roots.push({ dir: stateDir("skills"), source: "user" });
  return roots;
}

/** Enumerate jardopi-root skills with Pi's native loader; first root wins name collisions. */
function loadJardopiSkills(cwd: string, projectTrusted: boolean): JardopiSkill[] {
  const byName = new Map<string, JardopiSkill>();
  for (const root of jardopiRoots(cwd, projectTrusted)) {
    for (const skill of loadSkillsFromDir({ dir: root.dir, source: root.source }).skills) {
      if (!byName.has(skill.name)) byName.set(skill.name, { skill, source: root.source });
    }
  }
  return [...byName.values()];
}

/** Enabled jardopi skills: global switch on, active profile's gate allows. */
function enabledSkills(cwd: string, projectTrusted: boolean): JardopiSkill[] {
  if (!skillsGloballyOn(cwd)) return [];
  const gate = skillGate(cwd);
  return loadJardopiSkills(cwd, projectTrusted).filter((entry) =>
    gateAllows(gate, entry.skill.name),
  );
}

/**
 * Matches Pi's native `<available_skills>` system-prompt block (optional prose
 * preamble + the XML block). Anchored on the spec-defined tags (agentskills.io),
 * not Pi's prose, so a wording change in Pi cannot let a skill leak through.
 */
const NATIVE_SKILLS_BLOCK =
  /\n*(?:The following skills provide specialized instructions[\s\S]*?)?<available_skills>[\s\S]*?<\/available_skills>/g;

/**
 * One `<skill>…</skill>` entry as `formatSkillsForPrompt` emits it: captures the
 * (already XML-escaped) name and location so an already-seen skill can be
 * re-rendered as a compact self-closing tag without its description.
 */
const SKILL_ENTRY =
  /  <skill>\n    <name>([\s\S]*?)<\/name>\n    <description>[\s\S]*?<\/description>\n    <location>([\s\S]*?)<\/location>\n  <\/skill>/g;

/**
 * Session description-cache: the model only needs each skill's full
 * description once. `emittedDescriptions` remembers which names were sent this
 * session; after that a skill renders as `<skill name="…" location="…" />`
 * (name + location, no description). `lastSkillsSignature` resets the cache
 * when the enabled-skills set changes; the default export resets both on
 * session start. Both are module-scoped — one live extension per session.
 */
const emittedDescriptions = new Set<string>();
let lastSkillsSignature: string | undefined;

/** Drop the description from any skill whose name was already emitted this session. */
function compactEmittedSkills(block: string): string {
  return block.replace(SKILL_ENTRY, (full: string, name: string, location: string) => {
    if (emittedDescriptions.has(name)) {
      return `  <skill name="${name}" location="${location}" />`;
    }
    emittedDescriptions.add(name);
    return full;
  });
}

/**
 * Matches an expanded skill block in the exact shape Pi's `_expandSkillCommand`
 * produces; captures the `location` attribute — the file Pi actually read.
 * Non-greedy body: a hostile body embedding `</skill>` can only truncate its
 * own block, never swallow adjacent message text.
 */
const EXPANDED_SKILL_BLOCK = /<skill name="[^"\n]*" location="([^"\n]*)">[\s\S]*?<\/skill>/g;

const REMOVED_BLOCK_NOTICE =
  "[jardopi-skills removed a skill block whose source is outside the jardopi skill roots]";

/**
 * Strip expanded skill blocks whose location is outside the allowed jardopi
 * roots. Returns the rewritten text, or undefined when nothing was stripped.
 */
function stripForeignSkillBlocks(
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

const USAGE = "/skills [on|off|enable <name>|disable <name>]";

/** `[source, trust, manual?]` flags shared by the text listing and the picker rows. */
function skillFlags(entry: JardopiSkill, projectTrusted: boolean): string[] {
  const trust = entry.source === "user" || projectTrusted ? "trusted" : "untrusted";
  const flags = [entry.source, trust];
  if (entry.skill.disableModelInvocation) flags.push("manual");
  return flags;
}

function formatSkillLine(entry: JardopiSkill, gate: ToggleGate, projectTrusted: boolean): string {
  const state = gateAllows(gate, entry.skill.name) ? "on" : "off";
  return `${state.padEnd(3)} ${entry.skill.name} — ${entry.skill.description} [${skillFlags(entry, projectTrusted).join(", ")}]`;
}

/** Bare `/skills` header line: global switch + which profile toggles apply to. */
function skillsHeader(cwd: string): string {
  const active = activeProfile(cwd);
  const perProfile = readProfile(active)?.skills !== undefined;
  const globalState = skillsGloballyOn(cwd) ? "on" : "off";
  const suffix = perProfile ? ` · toggles: profile "${active}"` : "";
  return `skills: ${globalState} (global — /skills on|off)${suffix}`;
}

// ── /skills toggle picker ───────────────────────────────────────────

const PICKER_MAX_VISIBLE = 10;
// The centered frame gives the toggle list room: a wider name column so the
// `name  ·  state · flags` two-column rows breathe instead of squeezing.
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 40,
};
export const PICKER_HINT = "enter select · u update · q/esc close";

/**
 * Sentinel row values for the two always-present action rows. A NUL prefix can
 * never collide with a real skill name (Pi's `validateName` rejects it), so
 * `Enter` can tell an action row from a skill row by value alone.
 */
const INSTALL_VALUE = " install";
const SEARCH_VALUE = " search";

/** What the `/skills` board resolves on Enter (or `u`); Esc resolves undefined. */
export type SkillsAction =
  | { kind: "toggle"; name: string }
  | { kind: "install" }
  | { kind: "search" }
  | { kind: "update"; name: string };

/** Picker rows: value/label = skill name, subtitle = enabled/disabled + flags. */
export function buildSkillsMenu(cwd: string, projectTrusted: boolean): SelectItem[] {
  const gate = skillGate(cwd);
  return loadJardopiSkills(cwd, projectTrusted).map((entry) => {
    const state = gateAllows(gate, entry.skill.name) ? "on" : "off";
    return {
      value: entry.skill.name,
      label: entry.skill.name,
      description: `${state} · ${skillFlags(entry, projectTrusted).join(", ")}`,
    };
  });
}

/** The always-present install/search action rows (so the board is never blank). */
const ACTION_ITEMS: SelectItem[] = [
  {
    value: INSTALL_VALUE,
    label: "install a skill",
    description: "from a github url or local path",
  },
  {
    value: SEARCH_VALUE,
    label: "search skills",
    description: "search github for skills to install",
  },
];

/** The full board item list: skill rows followed by the two action rows. */
export function buildSkillsBoard(cwd: string, projectTrusted: boolean): SelectItem[] {
  return [...buildSkillsMenu(cwd, projectTrusted), ...ACTION_ITEMS];
}

/** Map a row value to the action Enter should resolve. */
function actionForValue(value: string): SkillsAction {
  if (value === INSTALL_VALUE) return { kind: "install" };
  if (value === SEARCH_VALUE) return { kind: "search" };
  return { kind: "toggle", name: value };
}

/**
 * Wire a `SelectList` overlay component with a key-hint footer: preselects
 * `activeIndex`, resolves an action on Enter (toggle a skill, or open the
 * install/search flow), resolves `{ kind: "update" }` on `u` over a skill row,
 * and `undefined` on Esc. The caller re-renders a fresh picker after each action
 * to keep the board "open" — see `skillsToggleLoop`.
 */
export function createSkillsPicker(
  items: SelectItem[],
  activeIndex: number,
  listTheme: SelectListTheme,
  done: (action: SkillsAction | undefined) => void,
  framed = false,
): Component {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
  list.onSelect = (item): void => {
    done(actionForValue(item.value));
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      // Mounted inside the centered-overlay frame the legend sits on the frame's
      // bottom rule, so the in-body hint is dropped to avoid a duplicate.
      const lines = framed ? list.render(width) : [...list.render(width), PICKER_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      // `u` updates the hovered skill (re-fetch from its origin). It is inert on
      // an action row, which has no origin to update.
      if (data === "u") {
        const value = list.getSelectedItem()?.value;
        if (value !== undefined && value !== INSTALL_VALUE && value !== SEARCH_VALUE) {
          done({ kind: "update", name: value });
        }
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/** Flip one skill for the ACTIVE profile (or the legacy global list, migrating it in). */
function persistSkillToggle(cwd: string, name: string, enable: boolean): string | undefined {
  const active = activeProfile(cwd);
  const profile = readProfile(active);
  if (profile !== undefined) {
    const migrated = migrateLegacyToggle(profile);
    const gate = migrated.skills ?? {};
    writeProfile({ ...migrated, skills: setGateEntry(gate, name, enable) });
    return active;
  }
  const disabled = readDisabled();
  if (enable) disabled.delete(name);
  else disabled.add(name);
  writeDisabled(disabled);
  return undefined;
}

/**
 * Reopen the board until Esc; every action (toggle a skill, or open the
 * install/search/update flow) is applied and persisted, then the rows are
 * rebuilt so the reopened board reflects the new state — the SelectList itself
 * closes on Enter, so this loop is what keeps the board "open" until the user
 * backs out. Returns whether anything changed (a reload is only needed then).
 */
async function skillsToggleLoop(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  projectTrusted: boolean,
): Promise<boolean> {
  let dirty = false;
  let lastIndex = 0;
  for (;;) {
    // The two action rows are always present, so the board is never blank —
    // even the first-run zero-skills state offers install/search.
    const items = buildSkillsBoard(ctx.cwd, projectTrusted);
    // A centered floating overlay: a titled framed card over the
    // transcript, wide enough for the two-column skill toggles and the
    // install/search action rows. The frame draws the key legend on its bottom
    // rule, so the picker renders `framed`. `mountBoard` degrades to an anchored
    // mount on a host without centered-overlay support.
    const action = await mountBoard<SkillsAction | undefined>(
      ctx,
      (done) =>
        createSkillsPicker(
          items,
          Math.min(lastIndex, items.length - 1),
          getSelectListTheme(),
          done,
          true,
        ),
      { height: "centered", title: "skills", legend: () => [PICKER_HINT] },
    );
    if (action === undefined) return dirty;
    switch (action.kind) {
      case "toggle": {
        lastIndex = Math.max(
          0,
          items.findIndex((item) => item.value === action.name),
        );
        persistSkillToggle(ctx.cwd, action.name, !gateAllows(skillGate(ctx.cwd), action.name));
        dirty = true;
        break;
      }
      case "install":
        if (await runInstallFlow(pi, ctx)) dirty = true;
        break;
      case "search":
        if (await runSearchFlow(pi, ctx)) dirty = true;
        break;
      case "update":
        if (await runUpdateFlow(pi, ctx, action.name)) dirty = true;
        break;
    }
  }
}

// ── install / search / update flows ──────────────────────────────────

/**
 * Resolve a source (local path or GitHub repo), discover the standard skills in
 * it, show the trust-gate preview, and — on confirm — copy them into the user
 * skills root (`~/.pi/agent/jardopi/skills/`), overwriting a same-named skill
 * (the update path). `only` narrows a multi-skill source to one skill (update).
 * Returns whether at least one skill was installed. Nothing from a skill is ever
 * executed; `git` runs against the URL, not against file contents.
 */
async function installFromSource(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  source: string,
  only?: string,
): Promise<boolean> {
  const skillsRoot = stateDir("skills");
  const local = expandHome(source);
  let discovered: DiscoveredSkill[];
  let cleanup: (() => void) | undefined;
  if (existsSync(local)) {
    discovered = discoverSkills(local);
  } else {
    const spec = parseGitHubUrl(source);
    if (spec === undefined) {
      ctx.ui.notify(
        "skills: not a local path or github url — try owner/repo or a full path",
        "warning",
      );
      return false;
    }
    const tmp = mkdtempSync(join(tmpdir(), "jardopi-skill-"));
    cleanup = (): void => rmSync(tmp, { recursive: true, force: true });
    const cloned = await cloneRepo(spec, tmp, pi.exec);
    if (!cloned.ok) {
      cleanup();
      ctx.ui.notify(`skills: clone failed — ${cloned.error ?? "unknown error"}`, "warning");
      return false;
    }
    discovered = discoverSkills(cloned.dir);
  }
  if (only !== undefined) {
    discovered = discovered.filter((skill) => sanitizeSkillName(skill.name) === only);
  }
  if (discovered.length === 0) {
    cleanup?.();
    ctx.ui.notify("skills: no SKILL.md skill found at that source", "warning");
    return false;
  }
  const ok = await ctx.ui.confirm("install skills", installPreview(discovered, skillsRoot));
  if (!ok) {
    cleanup?.();
    ctx.ui.notify("skills: install cancelled", "info");
    return false;
  }
  let installed = 0;
  for (const skill of discovered) {
    try {
      const result = installSkill(skill, skillsRoot);
      recordOrigin(result.name, source);
      installed += 1;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "install failed";
      ctx.ui.notify(`skills: ${skill.name} skipped — ${detail}`, "warning");
    }
  }
  cleanup?.();
  if (installed === 0) return false;
  ctx.ui.notify(`skills: installed ${installed} skill(s) — reloading on close`, "info");
  return true;
}

/** The board's install action: ask for a source, then install from it. */
async function runInstallFlow(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<boolean> {
  const sourceStep: FormStep = {
    kind: "input",
    key: "source",
    title: "install skill — github url or local path",
    placeholder: "owner/repo or ~/path/to/skill",
  };
  const result = await runForm(ctx, [sourceStep], getSelectListTheme(), "centered");
  const source = result.aborted ? undefined : result.values["source"];
  if (source === undefined || source.trim() === "") {
    ctx.ui.notify("skills: install cancelled", "info");
    return false;
  }
  return installFromSource(pi, ctx, source.trim());
}

/** The board's search action: query GitHub, pick a repo, then install from it. */
async function runSearchFlow(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<boolean> {
  const queryStep: FormStep = {
    kind: "input",
    key: "query",
    title: "search github for skills",
    placeholder: "e.g. claude agent skills",
  };
  const result = await runForm(ctx, [queryStep], getSelectListTheme(), "centered");
  const query = result.aborted ? undefined : result.values["query"];
  if (query === undefined || query.trim() === "") {
    ctx.ui.notify("skills: search cancelled", "info");
    return false;
  }
  const { hits, error } = await searchGitHub(query.trim(), pi.exec);
  if (error !== undefined) {
    ctx.ui.notify(`skills: search failed — ${error}`, "warning");
    return false;
  }
  if (hits.length === 0) {
    ctx.ui.notify("skills: no repos found — try a different query", "info");
    return false;
  }
  const items: SelectItem[] = hits.map((hit) => ({
    value: hit.fullName,
    label: hit.fullName,
    description: hit.description === "" ? "(no description)" : hit.description,
  }));
  const chosen = await pickValue(ctx, items, undefined, "centered");
  if (chosen === undefined) return false;
  return installFromSource(pi, ctx, chosen);
}

/**
 * The board's update action (`u`): re-install the hovered skill from the origin
 * recorded at install time; if none is remembered, ask for the source. The
 * re-install overwrites the existing skill dir.
 */
async function runUpdateFlow(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  name: string,
): Promise<boolean> {
  const stored = readOrigins()[name];
  if (stored !== undefined) return installFromSource(pi, ctx, stored, name);
  const sourceStep: FormStep = {
    kind: "input",
    key: "source",
    title: `update ${name} — source`,
    placeholder: "owner/repo or ~/path/to/skill",
  };
  const result = await runForm(ctx, [sourceStep], getSelectListTheme(), "centered");
  const source = result.aborted ? undefined : result.values["source"];
  if (source === undefined || source.trim() === "") {
    ctx.ui.notify("skills: update cancelled", "info");
    return false;
  }
  return installFromSource(pi, ctx, source.trim(), name);
}

export default function (pi: ExtensionAPI): void {
  // Session start: forget which descriptions were emitted last session.
  emittedDescriptions.clear();
  lastSkillsSignature = undefined;

  // Hand Pi's native loader the enabled jardopi skills — and nothing else.
  pi.on("resources_discover", async (event, ctx) => {
    return {
      skillPaths: enabledSkills(event.cwd, ctx.isProjectTrusted()).map(
        (entry) => entry.skill.filePath,
      ),
    };
  });

  // Rebuild the <available_skills> block from enabled jardopi skills only.
  // Pi natively auto-discovers repo roots (.agents/skills, .pi/skills) in
  // trusted projects; this hook is what keeps those out of the prompt.
  pi.on("before_agent_start", async (event, ctx) => {
    const current = typeof event.systemPrompt === "string" ? event.systemPrompt : "";
    const skills = enabledSkills(ctx.cwd, ctx.isProjectTrusted()).map((entry) => entry.skill);
    // Reset the description-cache whenever the enabled-skills set changes,
    // so a newly-added skill's description is emitted in full at least once.
    const signature = skills
      .map((skill) => skill.name)
      .toSorted()
      .join(" ");
    if (signature !== lastSkillsSignature) {
      emittedDescriptions.clear();
      lastSkillsSignature = signature;
    }
    const rebuilt =
      current.replace(NATIVE_SKILLS_BLOCK, "") +
      compactEmittedSkills(formatSkillsForPrompt(skills));
    if (rebuilt === current) return undefined;
    return { systemPrompt: rebuilt };
  });

  // Later choke point: Pi's steer()/followUp() expand /skill:<name>
  // natively WITHOUT emitting `input`, resolving the name against
  // auto-discovered repo skills too — so the `input` hook alone cannot cover
  // them. `context` fires before every LLM call and may replace messages:
  // strip any expanded skill block in a user message whose location is not
  // under a jardopi root (project root counts only while trusted).
  pi.on("context", async (event, ctx) => {
    const allowedRoots = jardopiRoots(ctx.cwd, ctx.isProjectTrusted()).map((root) => root.dir);
    let changed = false;
    for (const message of event.messages) {
      if (message.role !== "user") continue;
      if (typeof message.content === "string") {
        const stripped = stripForeignSkillBlocks(message.content, allowedRoots);
        if (stripped !== undefined) {
          message.content = stripped;
          changed = true;
        }
        continue;
      }
      for (const part of message.content) {
        if (part.type !== "text") continue;
        const stripped = stripForeignSkillBlocks(part.text, allowedRoots);
        if (stripped !== undefined) {
          part.text = stripped;
          changed = true;
        }
      }
    }
    return changed ? { messages: event.messages } : undefined;
  });

  // Native `/skill:<name>`: expand enabled jardopi skills from their VERIFIED
  // file (a repo skill of the same name shadows the name in Pi's own lookup);
  // decline everything else. Runs before Pi's `_expandSkillCommand`.
  pi.on("input", async (event, ctx) => {
    if (!event.text.startsWith("/skill:")) return undefined;
    const spaceIndex = event.text.indexOf(" ");
    const name = spaceIndex === -1 ? event.text.slice(7) : event.text.slice(7, spaceIndex);
    const args = spaceIndex === -1 ? "" : event.text.slice(spaceIndex + 1).trim();
    if (!skillsGloballyOn(ctx.cwd)) {
      ctx.ui.notify("skills: globally off — run /skills on", "warning");
      return { action: "handled" };
    }
    const entry = loadJardopiSkills(ctx.cwd, ctx.isProjectTrusted()).find(
      (candidate) => candidate.skill.name === name,
    );
    if (entry === undefined || !gateAllows(skillGate(ctx.cwd), name)) {
      ctx.ui.notify(`skills: "${name}" is not an enabled jardopi skill — see /skills`, "warning");
      return { action: "handled" };
    }
    let body: string;
    try {
      body = stripFrontmatter(readFileSync(entry.skill.filePath, "utf8")).trim();
    } catch {
      ctx.ui.notify(`skills: cannot read ${entry.skill.filePath}`, "error");
      return { action: "handled" };
    }
    // Same block shape Pi's native _expandSkillCommand produces.
    const block =
      `<skill name="${entry.skill.name}" location="${entry.skill.filePath}">\n` +
      `References are relative to ${entry.skill.baseDir}.\n\n${body}\n</skill>`;
    return { action: "transform", text: args === "" ? block : `${block}\n\n${args}` };
  });

  pi.registerCommand("skills", {
    description: `List or toggle jardopi skills: ${USAGE}`,
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const trimmed = args.trim();
      if (trimmed === "") {
        const projectTrusted = ctx.isProjectTrusted();
        if (!ctx.hasUI) {
          const skills = loadJardopiSkills(ctx.cwd, projectTrusted);
          const gate = skillGate(ctx.cwd);
          const lines = [skillsHeader(ctx.cwd)];
          if (skills.length === 0) lines.push("no skills found");
          for (const entry of skills) {
            lines.push(formatSkillLine(entry, gate, projectTrusted));
          }
          if (!projectTrusted) {
            const override = projectOverrideDir(ctx.cwd);
            if (override !== undefined && existsSync(join(override, "skills"))) {
              lines.push("project skills (.pi/jardopi/skills) hidden — project untrusted");
            }
          }
          ctx.ui.notify(lines.join("\n"), "info");
          return;
        }
        ctx.ui.notify(skillsHeader(ctx.cwd), "info");
        if (await skillsToggleLoop(pi, ctx, projectTrusted)) await ctx.reload();
        return;
      }
      const spaceIndex = trimmed.indexOf(" ");
      const op = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
      const name = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1).trim();
      if (op === "on" || op === "off") {
        const manager = SettingsManager.create(ctx.cwd, agentDir());
        manager.setEnableSkillCommands(op === "on");
        await manager.flush();
        ctx.ui.notify(`skills: ${op} (Pi enableSkillCommands)`, "info");
        await ctx.reload();
        return;
      }
      if (op === "enable" || op === "disable") {
        if (name === "") {
          ctx.ui.notify(`skills: ${op} requires a skill name — ${USAGE}`, "warning");
          return;
        }
        const known = loadJardopiSkills(ctx.cwd, ctx.isProjectTrusted()).some(
          (entry) => entry.skill.name === name,
        );
        if (!known) {
          ctx.ui.notify(`skills: unknown skill "${name}"`, "warning");
          return;
        }
        // Per-profile toggle; the first write migrates the legacy list.
        const persistedProfile = persistSkillToggle(ctx.cwd, name, op === "enable");
        ctx.ui.notify(
          persistedProfile !== undefined
            ? `skills: ${name} ${op}d (profile ${persistedProfile})`
            : `skills: ${name} ${op}d`,
          "info",
        );
        await ctx.reload();
        return;
      }
      ctx.ui.notify(`skills: unknown subcommand "${op}" — ${USAGE}`, "warning");
    },
  });
}
