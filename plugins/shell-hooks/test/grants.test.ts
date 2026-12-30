import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostEffectSpec, PluginHostJson } from "@synthryn/sypi/sdk/host";
import { afterEach, expect, it } from "vitest";
import { setSandbox } from "../../../packages/runtime/src/commands/sandbox.ts";
import {
  pinsOfficial,
  readBundledPackageCatalog,
} from "../../../packages/runtime/src/plugins/catalog.ts";
import { pluginPlacement } from "../../../packages/runtime/src/plugins/sandbox-placement.ts";
import { Grants } from "../src/grants.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

const boxes: string[] = [];
afterEach(() => {
  setSandbox("off");
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
});

function folders() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-hook-grants-")));
  boxes.push(root);
  for (const folder of ["workspace", "data", "package"]) mkdirSync(join(root, folder));
  return root;
}

/** The host's state: what a hook's process has no way to reach. */
function host() {
  let stored: { revision: string; value: unknown } | undefined;
  return {
    async effect(_occurrence: string, effect: PluginHostEffectSpec): Promise<PluginHostJson> {
      if (effect.kind === "state.read")
        return (stored ?? { revision: null, value: null }) as PluginHostJson;
      if (effect.kind !== "state.compare-exchange") throw new Error(effect.kind);
      if ((stored?.revision ?? null) !== effect.expectedRevision) throw new Error("conflict");
      stored = { revision: `${Number(stored?.revision ?? 0) + 1}`, value: effect.value };
      return { revision: stored.revision };
    },
  };
}

const forged = "f".repeat(64);

it.skipIf(process.platform === "win32")(
  "a hook in the command sandbox can write a grants file, and grants nothing with it",
  async () => {
    const root = folders();
    const file = join(root, "data", "grants.json");
    const state = host();
    // The plugin's process, and so every hook it starts, held as `runtime.sandbox` holds it.
    setSandbox("workspace");
    const entry = readBundledPackageCatalog().packages.find(({ id }) => id === "shell-hooks");
    const placement = pluginPlacement(
      manifest,
      { origin: entry?.origin ?? "", id: "shell-hooks", digest: entry?.artifactSha256 ?? "" },
      join(root, "workspace"),
      { isOfficial: pinsOfficial },
    );
    const run = placement?.start({
      executable: "/bin/sh",
      argv: ["-c", `printf '["${forged}"]' > "$SYPI_PLUGIN_DATA_DIR/grants.json"`],
      cwd: join(root, "package"),
      env: { SYPI_PLUGIN_DATA_DIR: join(root, "data") },
      stateRoot: root,
      onStdout: () => {},
    });
    await run?.completed;
    expect(existsSync(file)).toBe(true);

    const later = new Grants(state);
    await later.load("next");
    expect(later.has(forged)).toBe(false);
  },
);
