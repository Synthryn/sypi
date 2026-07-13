/** `jardopi uninstall [ext]` — remove jardopi extensions; optionally purge state. */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { ask, patchSettings, readManifest, writeManifest, type CliEnv } from "./lib.ts";

export interface UninstallResult {
  removed: string[];
  purgedState: boolean;
}

export async function uninstall(env: CliEnv, only?: string): Promise<UninstallResult> {
  const manifest = readManifest(env);
  const targets = only !== undefined ? [only] : Object.keys(manifest.extensions);
  if (only !== undefined && manifest.extensions[only] === undefined) {
    throw new Error(`extension "${only}" is not installed`);
  }

  const removed: string[] = [];
  for (const name of targets) {
    rmSync(join(env.agentDir, "extensions", name), { recursive: true, force: true });
    delete manifest.extensions[name];
    removed.push(name);
  }

  let purgedState = false;
  if (only === undefined) {
    // Full uninstall: also drop the installed core copy; state stays unless confirmed.
    rmSync(join(env.agentDir, "jardopi", "core"), { recursive: true, force: true });
    delete manifest.core;
    if (
      await ask("also remove ~/.pi/agent/jardopi state (profiles/memory/checkpoints)?", false, env)
    ) {
      rmSync(join(env.agentDir, "jardopi"), { recursive: true, force: true });
      purgedState = true;
    }
  }

  patchSettings(env, Object.keys(manifest.extensions));
  if (!purgedState) writeManifest(env, manifest);
  return { removed, purgedState };
}

export async function uninstallCommand(env: CliEnv, only?: string): Promise<number> {
  const result = await uninstall(env, only);
  console.log(
    `removed: ${result.removed.length > 0 ? result.removed.join(", ") : "nothing installed"}${
      result.purgedState ? "\nstate purged" : ""
    }`,
  );
  return 0;
}
