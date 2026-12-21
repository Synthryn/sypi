import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The package's version: the `@synthryn/sypi` package.json nearest above this file, in the source tree and in `dist/` alike. */
export const version = (): string => {
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    try {
      const found = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (found.name === "@synthryn/sypi") return found.version ?? "unknown";
    } catch {
      // No package.json here, or not one of ours: keep climbing.
    }
    if (dirname(dir) === dir) return "unknown";
  }
};
