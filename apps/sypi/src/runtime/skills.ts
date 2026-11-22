import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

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

/**
 * Read-only skill catalog for the client: one folder per skill under each root, described by its
 * SKILL.md. Roots are absolute or relative to `workspace`; a missing root or skill is skipped, and
 * the first root that holds a name wins.
 */
export async function listSkills(
  workspace: string,
  roots: readonly string[],
  signal?: AbortSignal,
): Promise<readonly SkillInfo[]> {
  const found = new Map<string, SkillInfo>();
  for (const root of roots) {
    const directory = isAbsolute(root) ? root : resolve(workspace, root);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      if (!entry.isDirectory() || found.has(entry.name)) continue;
      const text = await readFile(join(directory, entry.name, "SKILL.md"), "utf8").catch(
        () => undefined,
      );
      if (text === undefined) continue;
      found.set(entry.name, {
        name: header(text, "name") || entry.name,
        description: header(text, "description"),
        id: entry.name,
        path: join(directory, entry.name, "SKILL.md"),
        scope: relative(workspace, directory).startsWith("..") ? "global" : "project",
      });
    }
  }
  return [...found.values()];
}
