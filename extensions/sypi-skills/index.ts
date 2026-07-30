/**
 * sypi-skills — Pi-NATIVE skills, pinned to the two sypi roots.
 *
 * Points Pi's own skills machinery at the sypi roots instead of running a
 * parallel loader: `resources_discover` hands Pi the SKILL.md paths of every
 * enabled skill under the user root and the (trust-gated) project override;
 * Pi's native `loadSkills`/`formatSkillsForPrompt`/`/skill:<name>` do the rest.
 *
 * `/skills`: bare lists every skill; `enable|disable <name>` persists a
 * per-skill toggle (filtered into the paths handed to Pi); `on|off` flips Pi's
 * native `enableSkillCommands`. The toggle set lives in the active profile's
 * `skills` field; a legacy global `skills.json` disabled list is folded into a
 * profile's `skills` field the first time that profile is read, then renamed
 * to `.migrated` and never consulted again. With an interactive UI, bare
 * `/skills` opens a toggle picker (Enter flips, Esc closes + `/reload` applies).
 *
 * Isolation (still required — verified against Pi dist): Pi auto-discovers
 * `.agents/skills/` and `.pi/skills/` in trusted projects regardless of global
 * settings, so a cloned repo could otherwise inject a SKILL.md into the
 * prompt. Three hooks close that off: (1) `before_agent_start` rebuilds
 * `<available_skills>` from enabled sypi-root skills only; (2) the `input`
 * hook expands `/skill:<name>` itself from the verified sypi file (before
 * Pi's own lookup, which a same-named repo skill would otherwise shadow) and
 * declines every other `/skill:`; (3) since Pi's `steer()`/`followUp()` expand
 * skill commands without emitting `input`, a `context` hook (fires before
 * every LLM call) strips any expanded skill block whose location falls
 * outside the sypi roots.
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
} from "@synthryn/sypi-coding-agent";
import type { ExtensionAPI, ExtensionCommandContext, Skill } from "@synthryn/sypi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import type { Profile, ToggleGate } from "../../core/profile.ts";
import {
  activeProfile,
  gateAllows,
  readProfile,
  resolveProfile,
  setGateEntry,
  writeProfile,
} from "../../core/profile.ts";
import { agentDir, sypiHome, projectOverrideDir, stateDir } from "../../core/paths.ts";
import { clampLines } from "../../core/width.ts";
import { mountBoard, pickValue } from "../../core/tui/board.ts";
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

interface SypiSkill {
  skill: Skill;
  source: "user" | "project";
}

/** LEGACY per-skill disable list, persisted in sypi global state. */
function togglePath(): string {
  return join(sypiHome(), "skills.json");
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
  stateDir("."); // ensure sypi home exists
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
 * One-time, no-clobber migration off the legacy global skills.json: folds it
 * into the profile's `skills` field on first read, then renames the legacy
 * file so it's never consulted again — an already-migrated profile is untouched.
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

/** Active profile's `skills` field (migrating the legacy list in on first
 * read), or the legacy list directly with no profile file at all. */
function skillGate(cwd: string, projectTrusted: boolean): ToggleGate {
  const resolved = resolveProfile(cwd, projectTrusted)?.skills;
  if (resolved !== undefined) return resolved;
  const profile = readProfile(activeProfile(cwd, projectTrusted));
  if (profile !== undefined) return migrateLegacyToggle(profile).skills ?? {};
  return { disabled: [...readDisabled()].toSorted() };
}

/** Global switch — Pi's native `enableSkillCommands`, read from GLOBAL
 * settings only so a repo can't re-enable skills the user switched off. */
function skillsGloballyOn(cwd: string): boolean {
  return SettingsManager.create(cwd, agentDir()).getGlobalSettings().enableSkillCommands ?? true;
}

/** The only two skill roots sypi surfaces, project override first (wins on
 * collision); the project root is trust-gated and skipped when untrusted. */
function sypiRoots(
  cwd: string,
  projectTrusted: boolean,
): Array<{ dir: string; source: SypiSkill["source"] }> {
  const roots: Array<{ dir: string; source: SypiSkill["source"] }> = [];
  const override = projectOverrideDir(cwd);
  if (projectTrusted && override !== undefined) {
    roots.push({ dir: join(override, "skills"), source: "project" });
  }
  roots.push({ dir: stateDir("skills"), source: "user" });
  return roots;
}

/** Enumerate sypi-root skills with Pi's native loader; first root wins name collisions. */
function loadSypiSkills(cwd: string, projectTrusted: boolean): SypiSkill[] {
  const byName = new Map<string, SypiSkill>();
  for (const root of sypiRoots(cwd, projectTrusted)) {
    for (const skill of loadSkillsFromDir({ dir: root.dir, source: root.source }).skills) {
      if (!byName.has(skill.name)) byName.set(skill.name, { skill, source: root.source });
    }
  }
  return [...byName.values()];
}

/** Enabled sypi skills: global switch on, active profile's gate allows. */
function enabledSkills(cwd: string, projectTrusted: boolean): SypiSkill[] {
  if (!skillsGloballyOn(cwd)) return [];
  const gate = skillGate(cwd, projectTrusted);
  return loadSypiSkills(cwd, projectTrusted).filter((entry) => gateAllows(gate, entry.skill.name));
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

/** Names already sent in full this session; after that a skill renders as a
 * bare `<skill name="…" location="…" />` with no description. */
const emittedDescriptions = new Set<string>();
/** Resets `emittedDescriptions` whenever the enabled-skills set changes. */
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

/** Matches an expanded skill block, capturing its `location`. Non-greedy body:
 * a hostile body embedding `</skill>` can only truncate its own block, never
 * swallow adjacent message text. */
const EXPANDED_SKILL_BLOCK = /<skill name="[^"\n]*" location="([^"\n]*)">[\s\S]*?<\/skill>/g;

const REMOVED_BLOCK_NOTICE =
  "[sypi-skills removed a skill block whose source is outside the sypi skill roots]";

/**
 * Strip expanded skill blocks whose location is outside the allowed sypi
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
function skillFlags(entry: SypiSkill, projectTrusted: boolean): string[] {
  const trust = entry.source === "user" || projectTrusted ? "trusted" : "untrusted";
  const flags = [entry.source, trust];
  if (entry.skill.disableModelInvocation) flags.push("manual");
  return flags;
}

function formatSkillLine(entry: SypiSkill, gate: ToggleGate, projectTrusted: boolean): string {
  const state = gateAllows(gate, entry.skill.name) ? "on" : "off";
  return `${state.padEnd(3)} ${entry.skill.name} — ${entry.skill.description} [${skillFlags(entry, projectTrusted).join(", ")}]`;
}

/** Bare `/skills` header line: global switch + which profile toggles apply to. */
function skillsHeader(cwd: string, projectTrusted: boolean): string {
  const active = activeProfile(cwd, projectTrusted);
  const resolved = resolveProfile(cwd, projectTrusted);
  const perProfile = resolved?.skills !== undefined;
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
const INSTALL_VALUE = "\u0000install";
const SEARCH_VALUE = "\u0000search";

/** What the `/skills` board resolves on Enter (or `u`); Esc resolves undefined. */
export type SkillsAction =
  | { kind: "toggle"; name: string }
  | { kind: "install" }
  | { kind: "search" }
  | { kind: "update"; name: string };

/** Picker rows: value/label = skill name, subtitle = enabled/disabled + flags. */
export function buildSkillsMenu(cwd: string, projectTrusted: boolean): SelectItem[] {
  const gate = skillGate(cwd, projectTrusted);
  return loadSypiSkills(cwd, projectTrusted).map((entry) => {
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
 * Wire a `SelectList` overlay with a key-hint footer: resolves an action on
 * Enter (toggle/install/search), `{ kind: "update" }` on `u`, or undefined on
 * Esc. The caller re-renders a fresh picker after each action to keep the board open.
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
      // framed: the overlay frame already draws the legend — drop the in-body hint.
      const lines = framed ? list.render(width) : [...list.render(width), PICKER_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      // `u` re-fetches the hovered skill from its origin; inert on an action row.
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

/** Flip one skill for the active trusted-profile target (or migrate legacy global state). */
function persistSkillToggle(
  cwd: string,
  projectTrusted: boolean,
  name: string,
  enable: boolean,
): string | undefined {
  const active = activeProfile(cwd, projectTrusted);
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
 * Reopen the board until Esc; every action is applied and persisted, then the
 * rows are rebuilt — the SelectList itself closes on Enter, so this loop is
 * what keeps the board "open". Returns whether anything changed.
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
        persistSkillToggle(
          ctx.cwd,
          projectTrusted,
          action.name,
          !gateAllows(skillGate(ctx.cwd, projectTrusted), action.name),
        );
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
 * Resolve a source (local path or GitHub repo), discover skills in it, show
 * the trust-gate preview, and on confirm copy into the user skills root
 * (overwriting a same-named skill for update). Nothing from a skill executes.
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
    const tmp = mkdtempSync(join(tmpdir(), "sypi-skill-"));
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
  emittedDescriptions.clear();
  lastSkillsSignature = undefined;

  pi.on("resources_discover", async (event, ctx) => {
    return {
      skillPaths: enabledSkills(event.cwd, ctx.isProjectTrusted()).map(
        (entry) => entry.skill.filePath,
      ),
    };
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const current = typeof event.systemPrompt === "string" ? event.systemPrompt : "";
    const skills = enabledSkills(ctx.cwd, ctx.isProjectTrusted()).map((entry) => entry.skill);
    // Reset the cache when the enabled-skills set changes, so a newly-added
    // skill's description is emitted in full at least once.
    const signature = skills
      .map((skill) => skill.name)
      .toSorted()
      .join("\u0000");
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

  pi.on("context", async (event, ctx) => {
    const allowedRoots = sypiRoots(ctx.cwd, ctx.isProjectTrusted()).map((root) => root.dir);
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

  pi.on("input", async (event, ctx) => {
    if (!event.text.startsWith("/skill:")) return undefined;
    const spaceIndex = event.text.indexOf(" ");
    const name = spaceIndex === -1 ? event.text.slice(7) : event.text.slice(7, spaceIndex);
    const args = spaceIndex === -1 ? "" : event.text.slice(spaceIndex + 1).trim();
    if (!skillsGloballyOn(ctx.cwd)) {
      ctx.ui.notify("skills: globally off — run /skills on", "warning");
      return { action: "handled" };
    }
    const entry = loadSypiSkills(ctx.cwd, ctx.isProjectTrusted()).find(
      (candidate) => candidate.skill.name === name,
    );
    if (entry === undefined || !gateAllows(skillGate(ctx.cwd, ctx.isProjectTrusted()), name)) {
      ctx.ui.notify(`skills: "${name}" is not an enabled sypi skill — see /skills`, "warning");
      return { action: "handled" };
    }
    let body: string;
    try {
      body = stripFrontmatter(readFileSync(entry.skill.filePath, "utf8")).trim();
    } catch {
      ctx.ui.notify(
        `skills: cannot read ${entry.skill.filePath} - check the file exists and is readable, then run /skills`,
        "error",
      );
      return { action: "handled" };
    }
    // Same block shape Pi's native _expandSkillCommand produces.
    const block =
      `<skill name="${entry.skill.name}" location="${entry.skill.filePath}">\n` +
      `References are relative to ${entry.skill.baseDir}.\n\n${body}\n</skill>`;
    return { action: "transform", text: args === "" ? block : `${block}\n\n${args}` };
  });

  pi.registerCommand("skills", {
    description: `List or toggle sypi skills: ${USAGE}`,
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const trimmed = args.trim();
      if (trimmed === "") {
        const projectTrusted = ctx.isProjectTrusted();
        if (!ctx.hasUI) {
          const skills = loadSypiSkills(ctx.cwd, projectTrusted);
          const gate = skillGate(ctx.cwd, projectTrusted);
          const lines = [skillsHeader(ctx.cwd, projectTrusted)];
          if (skills.length === 0) lines.push("no skills found");
          for (const entry of skills) {
            lines.push(formatSkillLine(entry, gate, projectTrusted));
          }
          if (!projectTrusted) {
            const override = projectOverrideDir(ctx.cwd);
            if (override !== undefined && existsSync(join(override, "skills"))) {
              lines.push("project skills (.sypi/skills) hidden — project untrusted");
            }
          }
          ctx.ui.notify(lines.join("\n"), "info");
          return;
        }
        ctx.ui.notify(skillsHeader(ctx.cwd, projectTrusted), "info");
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
        const known = loadSypiSkills(ctx.cwd, ctx.isProjectTrusted()).some(
          (entry) => entry.skill.name === name,
        );
        if (!known) {
          ctx.ui.notify(`skills: unknown skill "${name}"`, "warning");
          return;
        }
        // Per-profile toggle; the first write migrates the legacy list.
        const persistedProfile = persistSkillToggle(
          ctx.cwd,
          ctx.isProjectTrusted(),
          name,
          op === "enable",
        );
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
