import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
    // Only the two settings the line needs: the full registry costs ~45 ms to load.
    const [
      { updateDefinitions },
      { profilesActive },
      { createRegistry },
      { Settings },
      { sypiHome },
    ] = await Promise.all([
      import("../config/domains/update.ts"),
      import("../config/domains/profiles.ts"),
      import("../config/registry.ts"),
      import("../config/settings.ts"),
      import("../config/home.ts"),
    ]);
    const cwd = process.cwd();
    const settings = new Settings({
      registry: createRegistry([updateDefinitions.channel, profilesActive]),
      home: sypiHome(process.env),
      workspace: realpathSync(resolve(cwd, where.workspace ?? ".")),
      onError: () => undefined,
      ...(where.config === undefined ? {} : { globalFile: resolve(cwd, where.config) }),
    });
    settings.useProfile(settings.get(profilesActive) || undefined);
    channel = settings.get(updateDefinitions.channel);
    settings.close();
  } catch {
    // Unreadable settings: the default channel.
  }
  return `sypi ${version()} (${channel})`;
}
