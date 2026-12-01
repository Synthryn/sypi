import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { relativeParts, resourceIdentity, sameResource } from "../tools/managed-files/identity.ts";
import type { ManagedSkillSource } from "../tools/managed-files/types.ts";

const MAX_FILES = 64;
const MAX_DEPTH = 4;

/** The extra files of the skills a run selected, read under the grant that admitted each skill. */
export interface SkillFiles {
  /** The skill's files (relative, `/` separated); undefined when its folder is gone or its grant revoked. */
  list(skillId: string): readonly string[] | undefined;
  /** The real path of one plain file inside the skill's folder, or undefined when it is none. */
  locate(skillId: string, path: string): string | undefined;
}

/**
 * Same boundary as the skill-resource tool: the folder must still be the one the skill was admitted
 * from (identity), its grant must not be revoked, and nothing on the way may be a link.
 */
export function createSkillFiles(
  sources: readonly ManagedSkillSource[],
  revoked: (grantId: string) => boolean,
): SkillFiles {
  const folder = (skillId: string): ManagedSkillSource | undefined => {
    const source = sources.find((candidate) => candidate.skillId === skillId);
    if (source === undefined || revoked(source.grantId)) return undefined;
    try {
      const info = lstatSync(source.skillDirectory, { bigint: true });
      return info.isDirectory() && sameResource(resourceIdentity(info), source.directoryIdentity)
        ? source
        : undefined;
    } catch {
      return undefined;
    }
  };
  const walk = (directory: string, prefix: string, depth: number, out: string[]): void => {
    const entries = readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    for (const entry of entries) {
      if (out.length >= MAX_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory() && depth < MAX_DEPTH)
        walk(join(directory, entry.name), `${name}/`, depth + 1, out);
      else if (entry.isFile()) out.push(name);
    }
  };
  return {
    list(skillId) {
      const source = folder(skillId);
      if (source === undefined) return undefined;
      const out: string[] = [];
      try {
        walk(source.skillDirectory, "", 0, out);
      } catch {
        return undefined;
      }
      return out;
    },
    locate(skillId, path) {
      const source = folder(skillId);
      if (source === undefined) return undefined;
      try {
        const parts = relativeParts(path, "skill file path");
        let current = source.skillDirectory;
        for (const [index, part] of parts.entries()) {
          current = join(current, part);
          const step = lstatSync(current);
          const last = index === parts.length - 1;
          if (last ? !step.isFile() || step.nlink !== 1 : !step.isDirectory()) return undefined;
        }
        return current;
      } catch {
        return undefined;
      }
    },
  };
}
