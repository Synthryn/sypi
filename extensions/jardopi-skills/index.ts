/**
 * jardopi-skills — Pi-NATIVE skills, pinned to the two jardopi roots (PLAN ext #14, T-063).
 *
 * Architecture (T-063 pivot): instead of running a parallel SKILL.md loader,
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
 * toggle (Pi has no per-skill switch) in `~/.pi/agent/jardopi/skills.json` and
 * is enforced by filtering the paths handed to Pi; `on|off` is the global
 * switch, written to Pi's native `enableSkillCommands` setting.
 *
 * Isolation (T-040) — still required, verified against Pi dist: Pi's package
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
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import {
  formatSkillsForPrompt,
  loadSkillsFromDir,
  SettingsManager,
  stripFrontmatter,
} from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionCommandContext, Skill } from "@earendil-works/pi-coding-agent";
import { agentDir, jardopiHome, projectOverrideDir, stateDir } from "../../core/index.ts";

interface JardopiSkill {
  skill: Skill;
  source: "user" | "project";
}

/** Per-skill disable list, persisted in jardopi global state (L3). */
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

/** Enabled jardopi skills: global switch on, per-skill toggle not set. */
function enabledSkills(cwd: string, projectTrusted: boolean): JardopiSkill[] {
  if (!skillsGloballyOn(cwd)) return [];
  const disabled = readDisabled();
  return loadJardopiSkills(cwd, projectTrusted).filter((entry) => !disabled.has(entry.skill.name));
}

/**
 * Matches Pi's native `<available_skills>` system-prompt block (optional prose
 * preamble + the XML block). Anchored on the spec-defined tags (agentskills.io),
 * not Pi's prose, so a wording change in Pi cannot let a skill leak through.
 */
const NATIVE_SKILLS_BLOCK =
  /\n*(?:The following skills provide specialized instructions[\s\S]*?)?<available_skills>[\s\S]*?<\/available_skills>/g;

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

function formatSkillLine(
  entry: JardopiSkill,
  disabled: Set<string>,
  projectTrusted: boolean,
): string {
  const state = disabled.has(entry.skill.name) ? "off" : "on";
  const trust = entry.source === "user" || projectTrusted ? "trusted" : "untrusted";
  const flags = [entry.source, trust];
  if (entry.skill.disableModelInvocation) flags.push("manual");
  return `${state.padEnd(3)} ${entry.skill.name} — ${entry.skill.description} [${flags.join(", ")}]`;
}

export default function (pi: ExtensionAPI): void {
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
    const rebuilt =
      current.replace(NATIVE_SKILLS_BLOCK, "") +
      formatSkillsForPrompt(
        enabledSkills(ctx.cwd, ctx.isProjectTrusted()).map((entry) => entry.skill),
      );
    if (rebuilt === current) return undefined;
    return { systemPrompt: rebuilt };
  });

  // Later choke point (T-040): Pi's steer()/followUp() expand /skill:<name>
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
    if (entry === undefined || readDisabled().has(name)) {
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
        const skills = loadJardopiSkills(ctx.cwd, projectTrusted);
        const disabled = readDisabled();
        const globalState = skillsGloballyOn(ctx.cwd) ? "on" : "off";
        const lines = [`skills: ${globalState} (global — /skills on|off)`];
        if (skills.length === 0) lines.push("no skills found");
        for (const entry of skills) {
          lines.push(formatSkillLine(entry, disabled, projectTrusted));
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
        const disabled = readDisabled();
        if (op === "disable") disabled.add(name);
        else disabled.delete(name);
        writeDisabled(disabled);
        ctx.ui.notify(`skills: ${name} ${op}d`, "info");
        await ctx.reload();
        return;
      }
      ctx.ui.notify(`skills: unknown subcommand "${op}" — ${USAGE}`, "warning");
    },
  });
}
