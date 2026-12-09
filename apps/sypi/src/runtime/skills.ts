import { readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export interface SkillInfo {
  readonly name: string;
  readonly description: string;
  /** The skill's folder name, which the runtime uses as its id. */
  readonly id?: string;
  /** The SKILL.md that defines it. */
  readonly path?: string;
  /** `project` when found inside the workspace, else `global`. */
  readonly scope?: "global" | "project";
}

/** `key: value` from the YAML-style header of a SKILL.md; quotes around the value are dropped. */
function header(text: string, key: string): string {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)?.[1] ?? "";
  const line = new RegExp(`^${key}:[ \\t]*(.*)$`, "mu").exec(block)?.[1] ?? "";
  return line.trim().replace(/^(["'])(.*)\1$/u, "$2");
}

/** The short name of a skill root: its parent folder when it is called `skills` (`.claude/skills` is `claude`), else its own name. */
export function skillNamespace(directory: string): string {
  const parts = directory.split(/[\\/]/u).filter((part) => part !== "");
  const last = parts.at(-1) ?? "";
  const own = last === "skills" ? (parts.at(-2) ?? last) : last;
  return own.replace(/^\.+/u, "") || "root";
}

/**
 * Read-only skill catalog for the client: one folder per skill under each root, described by its
 * SKILL.md. Roots are absolute or relative to `workspace`; a missing root or skill is skipped. A
 * folder name held by several roots lists each as `<root-namespace>/<name>` so none is hidden.
 */
export async function listSkills(
  workspace: string,
  roots: readonly string[],
  signal?: AbortSignal,
): Promise<readonly SkillInfo[]> {
  const byFolder = new Map<string, SkillInfo[]>();
  const seen = new Set<string>();
  for (const root of roots) {
    const directory = isAbsolute(root) ? root : resolve(workspace, root);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      const path = join(directory, entry.name, "SKILL.md");
      if (!entry.isDirectory() || seen.has(path)) continue;
      const text = await readFile(path, "utf8").catch(() => undefined);
      if (text === undefined) continue;
      seen.add(path);
      const held = byFolder.get(entry.name) ?? [];
      held.push({
        name: header(text, "name") || entry.name,
        description: header(text, "description"),
        id: entry.name,
        path,
        scope: relative(workspace, directory).startsWith("..") ? "global" : "project",
      });
      byFolder.set(entry.name, held);
    }
  }
  return [...byFolder.values()].flatMap((held) => {
    if (held.length === 1) return held;
    const taken = new Set<string>();
    return held.map((skill) => {
      const space = skillNamespace(dirname(dirname(skill.path ?? "")));
      let name = `${space}/${skill.name}`;
      for (let n = 2; taken.has(name); n++) name = `${space}-${n}/${skill.name}`;
      taken.add(name);
      return { ...skill, name };
    });
  });
}
