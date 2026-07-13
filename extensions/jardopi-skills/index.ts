/**
 * jardopi-skills — Claude-Code `SKILL.md` format loader (PLAN ext #14).
 *
 * Adopts the CC skill FILE FORMAT, not Claude Code: a folder per skill holding
 * a `SKILL.md` with YAML frontmatter (`name`, `description`) and a markdown
 * body of progressive-disclosure instructions. One tool `skill` with
 * op:list|load|run. `run` marks a skill active for the session; the `context`
 * hook injects each active skill's body as a user message, deduped.
 * Discovery: user `jardopi/skills/` then project `.pi/jardopi/skills/`
 * (project wins on name collisions).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { projectOverrideDir, stateDir } from "../../core/index.ts";

interface Skill {
  name: string;
  description: string;
  body: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Split frontmatter (`name:`/`description:` lines only) from the body. */
function parseSkill(raw: string, folder: string): Skill {
  const match = FRONTMATTER.exec(raw);
  const front = match?.[1];
  if (match === null || front === undefined) {
    return { name: folder, description: "", body: raw.trim() };
  }
  let name = folder;
  let description = "";
  for (const line of front.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key === "name" && value !== "") name = value;
    if (key === "description") description = value;
  }
  return { name, description, body: raw.slice(match[0].length).trim() };
}

/** Discover skills: user `jardopi/skills/`, then project `.pi/jardopi/skills/` (later wins). */
function discoverSkills(cwd: string): Map<string, Skill> {
  const skills = new Map<string, Skill>();
  const roots = [stateDir("skills")];
  const override = projectOverrideDir(cwd);
  if (override !== undefined) roots.push(join(override, "skills"));
  for (const root of roots) {
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue; // root absent — nothing to discover here
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = join(root, entry.name, "SKILL.md");
      if (!existsSync(file)) continue;
      try {
        const skill = parseSkill(readFileSync(file, "utf8"), entry.name);
        skills.set(skill.name, skill);
      } catch {
        // unreadable SKILL.md — skip
      }
    }
  }
  return skills;
}

function markerFor(name: string): string {
  return `<skill name="${name}">`;
}

/** Does a message already carry a marker? Content is string | parts. */
function contentIncludes(content: unknown, needle: string): boolean {
  if (typeof content === "string") return content.includes(needle);
  if (Array.isArray(content)) {
    return content.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof (part as { text: unknown }).text === "string" &&
        (part as { text: string }).text.includes(needle),
    );
  }
  return false;
}

function errorResult(text: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("list"), Type.Literal("load"), Type.Literal("run")], {
    description:
      "list: discovered skills · load: return a skill's instructions once · " +
      "run: load and keep active for the session",
  }),
  name: Type.Optional(Type.String({ description: "Skill name (op:load / op:run)" })),
});

export default function (pi: ExtensionAPI): void {
  /** Skills activated via op:run this session (no persistence). */
  const active = new Set<string>();

  pi.registerTool({
    name: "skill",
    label: "Skill",
    description:
      "Claude-Code-format SKILL.md skills. skill op:list shows each skill's name and " +
      "description, op:load returns a skill's full instructions on demand, op:run does the " +
      "same and keeps the skill active in context for the rest of the session.",
    parameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const skills = discoverSkills(ctx.cwd);
      if (params.op === "list") {
        if (skills.size === 0) {
          return { content: [{ type: "text", text: "no skills found" }], details: undefined };
        }
        const lines = [...skills.values()].map((skill) =>
          skill.description === "" ? skill.name : `${skill.name} — ${skill.description}`,
        );
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { names: [...skills.keys()] },
        };
      }
      if (params.name === undefined || params.name.trim() === "") {
        return errorResult(`op:${params.op} requires name`);
      }
      const skill = skills.get(params.name.trim());
      if (skill === undefined) {
        return errorResult(`unknown skill: ${params.name.trim()}`);
      }
      if (params.op === "run") active.add(skill.name);
      return {
        content: [{ type: "text", text: skill.body }],
        details: { name: skill.name, active: [...active] },
      };
    },
  });

  // Inject each active skill's body as a user message, once.
  pi.on("context", async (event, ctx) => {
    if (active.size === 0) return undefined;
    const skills = discoverSkills(ctx.cwd);
    const blocks: string[] = [];
    for (const name of active) {
      const skill = skills.get(name);
      if (skill === undefined) continue; // activated skill vanished from disk
      const marker = markerFor(name);
      const alreadyInjected = event.messages.some(
        (message) => "content" in message && contentIncludes(message.content, marker),
      );
      if (alreadyInjected) continue;
      blocks.push(`${marker}\n${skill.body}\n</skill>`);
    }
    if (blocks.length === 0) return undefined;
    return {
      messages: [
        {
          role: "user",
          content: `Active skills:\n\n${blocks.join("\n\n")}`,
          timestamp: Date.now(),
        },
        ...event.messages,
      ],
    };
  });
}
