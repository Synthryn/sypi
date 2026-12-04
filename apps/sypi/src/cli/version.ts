import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The package's version: the `sypi` package.json nearest above this file, in the source tree and in `dist/` alike. */
export const version = (): string => {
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
};

/** `sypi <version> (<channel>)`: the channel is the effective `update.channel` setting, its default when the settings cannot be read. */
export async function versionLine(where: {
  readonly config?: string | undefined;
  readonly workspace?: string | undefined;
}): Promise<string> {
  let channel = "stable";
  try {
    const { SETTINGS } = await import("../config/definitions.ts");
    const { openSettings } = await import("./shared-io.ts");
    const definition = SETTINGS.get("update.channel");
    const settings = openSettings({ env: process.env, cwd: process.cwd() }, where);
    if (definition !== undefined) channel = String(settings.get(definition));
    settings.close();
  } catch {
    // Unreadable settings: the default channel.
  }
  return `sypi ${version()} (${channel})`;
}
