import { readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { inspectSkillDocument, isSkillName, MAX_SKILL_CANDIDATES } from "./discovery.ts";

/** About 1,000 tokens: under 1 % of a 128k context. */
const MAX_SKILL_LIST_BYTES = 4_000;

/**
 * The skills the model may load with `read`: names and places only, never their own text. Only
 * folders a read permission already covers, and none a link leads out of the workspace.
 */
let ticked: readonly string[] = [];

/** The skill folders of other tools the person ticked (`skills.sources`), workspace-relative. */
export function setListedSkillFolders(folders: readonly string[]): void {
  ticked = folders;
}

export async function skillList(input: {
  readonly workspaceRoot: string;
  readonly grants: readonly {
    readonly directory: string;
    readonly operations: readonly string[];
  }[];
  /** Skills to leave out: switched off, or already part of the request. */
  readonly omit: (skillId: string) => boolean;
}): Promise<string> {
  const workspace = await realpath(input.workspaceRoot);
  const folders = new Set<string>();
  for (const grant of input.grants) {
    if (!grant.operations.includes("read")) continue;
    folders.add(join(grant.directory, ".agents", "skills"));
    for (const folder of ticked) folders.add(join(grant.directory, folder));
    if (grant.directory !== ".") folders.add(grant.directory);
  }
  const lines: string[] = [];
  const listed = new Set<string>();
  let bytes = 0;
  let unlisted = 0;
  for (const folder of folders) {
    let real: string;
    let names: string[];
    try {
      real = await realpath(join(workspace, folder));
      if (relative(workspace, real).split(sep)[0] === "..") continue;
      names = await readdir(real);
    } catch {
      continue;
    }
    for (const name of names.toSorted().slice(0, MAX_SKILL_CANDIDATES)) {
      if (!isSkillName(name) || listed.has(name) || input.omit(name)) continue;
      if ((await inspectSkillDocument(real, name)).status !== "available") continue;
      listed.add(name);
      // The model is given workspace paths with forward slashes on every platform.
      const line = `- ${name}: ${join(folder, name, "SKILL.md").split(sep).join("/")}`;
      const size = Buffer.byteLength(line) + 1;
      if (bytes + size > MAX_SKILL_LIST_BYTES) unlisted += 1;
      else {
        bytes += size;
        lines.push(line);
      }
    }
  }
  if (lines.length === 0) return "";
  if (unlisted > 0) lines.push(`- and ${unlisted} more that are not listed`);
  return [
    "Skills in this workspace. When a task matches a skill's name, read its SKILL.md before you start; paths inside it are relative to its folder.",
    ...lines,
  ].join("\n");
}
