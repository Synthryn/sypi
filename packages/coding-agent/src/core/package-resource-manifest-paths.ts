import { resolve } from "node:path";
import { globSync } from "glob";
import { hasGlobPattern, isOverridePattern } from "./package-resources.ts";

export function resolveManifestEntryPaths(entries: string[], root: string): string[] {
  return entries
    .filter((entry) => !isOverridePattern(entry))
    .flatMap((entry) => {
      if (!hasGlobPattern(entry)) {
        return [resolve(root, entry)];
      }

      return globSync(entry, {
        cwd: root,
        absolute: true,
        dot: false,
        nodir: false,
      }).map((match) => resolve(match));
    });
}
