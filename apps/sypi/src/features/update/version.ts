import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The installed version: the `sypi` package.json nearest above this file, in the source tree and in `dist/` alike. */
export function installedVersion(): string {
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    try {
      const found = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (found.name === "sypi") return found.version ?? "unknown";
    } catch {
      // No package.json here, or not one of ours: keep climbing.
    }
    if (dirname(dir) === dir) return "unknown";
  }
}
