/**
 * sypi-skills — SyPi skills, pinned to the two SyPi roots.
 *
 * Points host skills machinery at SyPi roots instead of running a
 * parallel loader: `resources_discover` hands the host the SKILL.md paths of every
 * enabled skill under the user root and the (trust-gated) project override;
 * Host `loadSkills`/`formatSkillsForPrompt`/`/skill:<name>` do the rest.
 *
 * `/skills`: bare lists every skill; `enable|disable <name>` persists a
 * per-skill toggle (filtered into paths handed to the host); `on|off` flips host
 * native `enableSkillCommands`. The toggle set lives in the active profile's
 * `skills` block, read and written through the host scoped-settings surface;
 * a legacy global `skills.json` disabled list is folded into the active
 * profile's `skills` block the first time it is read, then renamed to
 * `.migrated` and never consulted again. With an interactive UI, bare
 * `/skills` opens a toggle picker (Enter flips, Esc closes + `/reload` applies).
 *
 * Isolation (still required): project-local host resources could otherwise
 * inject a SKILL.md into the prompt. Three hooks close that off: (1) `before_agent_start` rebuilds
 * `<available_skills>` from enabled sypi-root skills only; (2) the `input`
 * hook expands `/skill:<name>` itself from the verified sypi file (before
 * SyPi's own lookup, which a same-named repo skill would otherwise shadow) and
 * declines every other `/skill:`; (3) since SyPi's `steer()`/`followUp()` expand
 * skill commands without emitting `input`, a `context` hook (fires before
 * every LLM call) strips any expanded skill block whose location falls
 * outside the sypi roots.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  clampLines,
  getAgentDir,
  getSelectListTheme,
  mountBoard,
  parseToggleGate,
  pickValue,
  projectOverrideDir,
  runForm,
  SettingsManager,
  stripFrontmatter,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type FormStep,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  SelectList,
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";
import {
  type DiscoveredSkill,
  cloneRepo,
  discoverSkills,
  expandHome,
  formatInstallCount,
  installPreview,
  installSkill,
  parseGitHubUrl,
  readOrigins,
  recordOrigin,
  sanitizeSkillName,
  searchSkills,
  type SkillSearchHit,
  seedBundledSkills,
} from "./install.ts";
import { registerInlineSkillIdentifier } from "./inline.ts";
import {
  buildSkillsPrompt,
  enabledSkills,
  formatSkillLine,
  gateAllows,
  loadSypiSkills,
  resetEmittedDescriptions,
  setGateEntry,
  skillFlags,
  skillGate,
  skillsGloballyOn,
  skillsHeader,
  sypiRoots,
  stripForeignSkillBlocks,
} from "./skill-policy.ts";

seedBundledSkills(getAgentDir()); // seed bundled skills into the user root (absent-only, never overwrites)

const USAGE = "/skills [on|off|enable <name>|disable <name>]";

// ── /skills toggle picker ───────────────────────────────────────────

const PICKER_MAX_VISIBLE = 10;
// The centered frame gives the toggle list room: a wider name column so the
// `name  ·  state · flags` two-column rows breathe instead of squeezing.
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 40,
};
export const PICKER_HINT = "↑↓/wheel move · enter/click · u · q/esc";

/**
 * Sentinel row values for the two always-present action rows. A NUL prefix can
 * never collide with a real skill name (SyPi's `validateName` rejects it), so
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
export function buildSkillsMenu(ctx: ExtensionContext): SelectItem[] {
  const gate = skillGate(ctx);
  return loadSypiSkills(ctx).map((entry) => {
    const state = gateAllows(gate, entry.skill.name) ? "on" : "off";
    return {
      value: entry.skill.name,
      label: entry.skill.name,
      description: `${state} · ${skillFlags(entry, ctx.isProjectTrusted()).join(", ")}`,
    };
  });
}

/** The always-present install/search action rows (so the board is never blank). */
const ACTION_ITEMS: SelectItem[] = [
  {
    value: INSTALL_VALUE,
    label: "install a skill",
    description: "github url or local path",
  },
  {
    value: SEARCH_VALUE,
    label: "search skills",
    description: "skills.sh first, github fallback",
  },
];

/** The full board item list: skill rows followed by the two action rows. */
export function buildSkillsBoard(ctx: ExtensionContext): SelectItem[] {
  return [...buildSkillsMenu(ctx), ...ACTION_ITEMS];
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
    pointerPolicy: "full",
    render(width: number, context?: RenderContext): string[] {
      // framed: the overlay frame already draws the legend — drop the in-body hint.
      const lines = framed
        ? list.render(width, context)
        : [...list.render(width, context), PICKER_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      // `q` dismisses alongside Esc (host DISMISS_BINDING: a soft keyboard has
      // no Esc). Safe on a list, never on a text field where it would type.
      if (data === "q") {
        done(undefined);
        return;
      }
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

/** Flip one skill for the active trusted-profile target. */
function persistSkillToggle(
  ctx: ExtensionContext,
  name: string,
  enable: boolean,
): string | undefined {
  const gate = setGateEntry(parseToggleGate(ctx.readScopedSettings("skills")), name, enable);
  ctx.updateScopedSettings("skills", () => ({ ...gate }));
  return ctx.activeProfileName;
}

/**
 * Reopen the board until Esc; every action is applied and persisted, then the
 * rows are rebuilt — the SelectList itself closes on Enter, so this loop is
 * what keeps the board "open". Returns whether anything changed.
 */
async function skillsToggleLoop(api: ExtensionAPI, ctx: ExtensionContext): Promise<boolean> {
  let dirty = false;
  let lastIndex = 0;
  for (;;) {
    // The two action rows are always present, so the board is never blank —
    // even the first-run zero-skills state offers install/search.
    const items = buildSkillsBoard(ctx);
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
        persistSkillToggle(ctx, action.name, !gateAllows(skillGate(ctx), action.name));
        dirty = true;
        break;
      }
      case "install":
        if (await runInstallFlow(api, ctx)) dirty = true;
        break;
      case "search":
        if (await runSearchFlow(api, ctx)) dirty = true;
        break;
      case "update":
        if (await runUpdateFlow(api, ctx, action.name)) dirty = true;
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
  api: ExtensionAPI,
  ctx: ExtensionContext,
  source: string,
  only?: string,
): Promise<boolean> {
  const skillsRoot = join(getAgentDir(), "skills");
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
    const cloned = await cloneRepo(spec, tmp, api.exec.bind(api));
    if (!cloned.ok) {
      cleanup();
      ctx.ui.notify(`skills: clone failed — ${cloned.error ?? "unknown error"}`, "warning");
      return false;
    }
    discovered = discoverSkills(cloned.dir);
  }
  if (only !== undefined) {
    discovered = discovered.filter(
      (skill) => sanitizeSkillName(skill.name) === only || basename(skill.dir) === only,
    );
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
async function runInstallFlow(api: ExtensionAPI, ctx: ExtensionContext): Promise<boolean> {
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
  return installFromSource(api, ctx, source.trim());
}

export function formatSearchHitDescription(hit: SkillSearchHit): string {
  if (hit.installs === undefined) return hit.repository;
  return `${hit.repository} · ${formatInstallCount(hit.installs)}`;
}

const SEARCH_PICKER_HINT = "↑↓/wheel move · enter/click install · q/esc";

/** The board's search action: query skills.sh, fall back to GitHub, then install from it. */
async function runSearchFlow(api: ExtensionAPI, ctx: ExtensionContext): Promise<boolean> {
  const queryStep: FormStep = {
    kind: "input",
    key: "query",
    title: "search skills.sh for skills",
    placeholder: "e.g. claude agent skills",
  };
  const result = await runForm(ctx, [queryStep], getSelectListTheme(), "centered");
  const query = result.aborted ? undefined : result.values["query"];
  if (query === undefined || query.trim() === "") {
    ctx.ui.notify("skills: search cancelled", "info");
    return false;
  }
  const { hits, error } = await searchSkills(query.trim(), api.exec.bind(api));
  if (error !== undefined) {
    ctx.ui.notify(`skills: search failed — ${error}`, "warning");
    return false;
  }
  if (hits.length === 0) {
    ctx.ui.notify("skills: no repos found — try a different query", "info");
    return false;
  }
  const items: SelectItem[] = hits.map((hit) => ({
    value: hit.id,
    label: hit.name,
    description: formatSearchHitDescription(hit),
  }));
  const chosen = await pickValue(ctx, items, undefined, "centered", () => [SEARCH_PICKER_HINT]);
  if (chosen === undefined) return false;
  const hit = hits.find((candidate) => candidate.id === chosen);
  if (hit === undefined) {
    ctx.ui.notify("skills: selected search result is no longer available", "warning");
    return false;
  }
  return installFromSource(api, ctx, hit.installSource, hit.skillName);
}

/**
 * The board's update action (`u`): re-install the hovered skill from the origin
 * recorded at install time; if none is remembered, ask for the source. The
 * re-install overwrites the existing skill dir.
 */
async function runUpdateFlow(
  api: ExtensionAPI,
  ctx: ExtensionContext,
  name: string,
): Promise<boolean> {
  const stored = readOrigins()[name];
  if (stored !== undefined) return installFromSource(api, ctx, stored, name);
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
  return installFromSource(api, ctx, source.trim(), name);
}

export default function (api: ExtensionAPI): void {
  registerInlineSkillIdentifier(api);
  resetEmittedDescriptions();

  api.on("resources_discover", async (_event, ctx) => {
    return {
      skillPaths: enabledSkills(ctx).map((entry) => entry.skill.filePath),
    };
  });

  api.on("before_agent_start", async (event, ctx) => {
    const current = typeof event.systemPrompt === "string" ? event.systemPrompt : "";
    const skills = enabledSkills(ctx).map((entry) => entry.skill);
    const rebuilt = buildSkillsPrompt(current, skills);
    if (rebuilt === current) return undefined;
    return { systemPrompt: rebuilt };
  });

  api.on("context", async (event, ctx) => {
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

  api.on("input", async (event, ctx) => {
    if (!event.text.startsWith("/skill:")) return undefined;
    const spaceIndex = event.text.indexOf(" ");
    const name = spaceIndex === -1 ? event.text.slice(7) : event.text.slice(7, spaceIndex);
    const args = spaceIndex === -1 ? "" : event.text.slice(spaceIndex + 1).trim();
    if (!skillsGloballyOn(ctx)) {
      ctx.ui.notify("skills: globally off — run /skills on", "warning");
      return { action: "handled" };
    }
    const entry = loadSypiSkills(ctx).find((candidate) => candidate.skill.name === name);
    if (entry === undefined || !gateAllows(skillGate(ctx), name)) {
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
    // Same block shape host _expandSkillCommand produces.
    const block =
      `<skill name="${entry.skill.name}" location="${entry.skill.filePath}">\n` +
      `References are relative to ${entry.skill.baseDir}.\n\n${body}\n</skill>`;
    return { action: "transform", text: args === "" ? block : `${block}\n\n${args}` };
  });

  api.registerCommand("skills", {
    description: `list or toggle sypi skills: ${USAGE}`,
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const trimmed = args.trim();
      if (trimmed === "") {
        const projectTrusted = ctx.isProjectTrusted();
        if (!ctx.hasUI) {
          const skills = loadSypiSkills(ctx);
          const gate = skillGate(ctx);
          const lines = [skillsHeader(ctx)];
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
        ctx.ui.notify(skillsHeader(ctx), "info");
        if (await skillsToggleLoop(api, ctx)) await ctx.reload();
        return;
      }
      const spaceIndex = trimmed.indexOf(" ");
      const op = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
      const name = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1).trim();
      if (op === "on" || op === "off") {
        const manager = SettingsManager.create(ctx.cwd, getAgentDir());
        manager.setEnableSkillCommands(op === "on");
        await manager.flush();
        ctx.ui.notify(`skills: ${op} (global skill commands)`, "info");
        await ctx.reload();
        return;
      }
      if (op === "enable" || op === "disable") {
        if (name === "") {
          ctx.ui.notify(`skills: ${op} requires a skill name — ${USAGE}`, "warning");
          return;
        }
        const known = loadSypiSkills(ctx).some((entry) => entry.skill.name === name);
        if (!known) {
          ctx.ui.notify(`skills: unknown skill "${name}"`, "warning");
          return;
        }
        // Per-profile toggle; the first write migrates the legacy list.
        const persistedProfile = persistSkillToggle(ctx, name, op === "enable");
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
