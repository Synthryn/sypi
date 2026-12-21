import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { SypiConfig } from "../../config/schema.ts";
import type { SkillInfo } from "../../runtime/skills.ts";
import { skillRoots } from "./shell.ts";
import type { ComposerSources } from "./sources.ts";

export type SkillExpansion =
  | {
      readonly ok: true;
      readonly text: string;
      /** The ids of the skills the text invoked, each once. */
      readonly used: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

export const readSkillFile = (path: string): Promise<string | undefined> =>
  readFile(path, "utf8").catch(() => undefined);

const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Whether the prompt invokes a skill and skills with slash commands are on; checked before any await so a plain send takes no extra tick. */
export const namesSkill = (text: string, config: SypiConfig["composer"]): boolean =>
  config.slashEnabled && config.skillEnabled && text.includes(`${config.slashPrefix}skill:`);

/** `expandSkillInvocations` with the skills found in the configured folders. */
export async function invokeSkills(
  text: string,
  config: SypiConfig["composer"],
  skills: ComposerSources["skills"],
  workspace: string,
): Promise<SkillExpansion | undefined> {
  const roots = skillRoots(config.skillRoots);
  const found = await skills(workspace, roots, new AbortController().signal);
  return expandSkillInvocations(text, found, config.slashPrefix);
}

/**
 * Turns `<prefix>skill:<name>` words, at the start of a prompt or anywhere after whitespace, into
 * the named skill's whole body and folder, followed by the rest of the prompt as the user's words.
 * `undefined` when the text invokes no skill; `read` returns a skill file's text.
 */
export async function expandSkillInvocations(
  text: string,
  skills: readonly SkillInfo[],
  slashPrefix: string,
  read: (path: string) => Promise<string | undefined> = readSkillFile,
): Promise<SkillExpansion | undefined> {
  const word = new RegExp(`(^|\\s)${escaped(slashPrefix)}skill:(\\S*)`, "gu");
  const named = [...text.matchAll(word)];
  if (named.length === 0) return undefined;
  const blocks: string[] = [];
  const used: string[] = [];
  const invoked = new Set<string>();
  for (const [, , name = ""] of named) {
    const skill = skills.find((s) => s.path !== undefined && (s.name === name || s.id === name));
    if (skill?.path === undefined) return { ok: false, reason: `no skill named "${name}"` };
    if (invoked.has(skill.path)) continue;
    invoked.add(skill.path);
    used.push(skill.id ?? skill.name);
    const document = await read(skill.path);
    if (document === undefined) return { ok: false, reason: `skill "${name}" could not be read` };
    blocks.push(
      [
        `[IMPORTANT: The user invoked the "${skill.name}" skill; follow its instructions. Full skill below.]`,
        document.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u, "").trim(),
        "---",
        `[Skill directory: ${dirname(skill.path)}]\nResolve relative paths in this skill against this absolute directory.`,
      ].join("\n\n"),
    );
  }
  const args = text
    .replace(word, "$1")
    .replace(/[ \t]{2,}/gu, " ")
    .trim();
  return {
    ok: true,
    text: [...blocks, ...(args === "" ? [] : [`User: ${args}`])].join("\n\n"),
    used,
  };
}
