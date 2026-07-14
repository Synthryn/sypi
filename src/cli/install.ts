/** `jardopi install [ext]` — copy core + ready extensions into the Pi agent dir. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ask,
  hashDir,
  installDeps,
  installExtensionDir,
  patchSettings,
  readCatalog,
  readManifest,
  replaceDir,
  seedProfiles,
  writeManifest,
  type CliEnv,
} from "./lib.ts";

export interface InstallResult {
  core: boolean;
  installed: string[];
  skipped: string[];
  deps: string[];
}

/** Install core + the named extension, or every ready one. Idempotent. */
export async function install(env: CliEnv, only?: string): Promise<InstallResult> {
  const catalog = readCatalog(env.repoRoot);
  const manifest = readManifest(env);
  const result: InstallResult = { core: false, installed: [], skipped: [], deps: [] };

  // 1. core — always converge.
  const coreSrc = join(env.repoRoot, catalog.core.path);
  const coreDest = join(env.agentDir, catalog.core.installTo);
  const coreHash = hashDir(coreSrc);
  if (manifest.core?.hash !== coreHash || !existsSync(coreDest)) {
    replaceDir(coreSrc, coreDest);
    manifest.core = { hash: coreHash };
    result.core = true;
  }

  // 2. pick extensions.
  const ready = catalog.extensions.filter((ext) => ext.ready);
  let chosen = ready;
  if (only !== undefined) {
    const match = catalog.extensions.find((ext) => ext.name === only);
    if (match === undefined) throw new Error(`unknown extension "${only}"`);
    if (!match.ready) throw new Error(`extension "${only}" is not ready:true in the catalog`);
    chosen = [match];
  } else if (ready.length > 0) {
    console.log(`ready extensions: ${ready.map((ext) => ext.name).join(", ")}`);
    const all = await ask(`install all ${ready.length}?`, true, env);
    if (!all) {
      chosen = [];
      for (const ext of ready) {
        if (await ask(`  install ${ext.name}?`, true, env)) chosen.push(ext);
      }
    }
  }

  // 3. copy chosen extensions.
  for (const ext of chosen) {
    if (manifest.ignore.includes(ext.name)) {
      result.skipped.push(ext.name);
      continue;
    }
    const src = join(env.repoRoot, "extensions", ext.name);
    if (!existsSync(src)) {
      result.skipped.push(ext.name);
      console.error(`warning: ${ext.name} is ready:true but has no source dir; skipped`);
      continue;
    }
    const hash = hashDir(src);
    installExtensionDir(src, join(env.agentDir, "extensions", ext.name));
    manifest.extensions[ext.name] = { hash, tier: ext.tier };
    result.installed.push(ext.name);
  }

  // 4. runtime deps for everything installed on this machine.
  result.deps = installDeps(env, catalog, Object.keys(manifest.extensions));

  // 5. settings bookkeeping + profile seed + manifest.
  patchSettings(env, Object.keys(manifest.extensions));
  seedProfiles(env);
  writeManifest(env, manifest);
  return result;
}

export async function installCommand(env: CliEnv, only?: string): Promise<number> {
  const result = await install(env, only);
  console.log(
    [
      result.core ? "core: installed/updated" : "core: up to date",
      `extensions installed: ${result.installed.length > 0 ? result.installed.join(", ") : "none"}`,
      result.deps.length > 0 ? `deps installed: ${result.deps.join(", ")}` : undefined,
      result.skipped.length > 0 ? `skipped: ${result.skipped.join(", ")}` : undefined,
    ]
      .filter((line) => line !== undefined)
      .join("\n"),
  );
  return 0;
}
