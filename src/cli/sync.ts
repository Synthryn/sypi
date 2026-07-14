/**
 * `jardopi sync` — converge this machine to the repo's ready catalog.
 * git pull, then: new ready → install; changed → re-copy; dropped/unready →
 * uninstall; core changed → re-copy. Honors the manifest ignore list.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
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
import { uninstall } from "./uninstall.ts";

export interface SyncResult {
  pulled: boolean;
  installed: string[];
  updated: string[];
  removed: string[];
  ignored: string[];
  coreUpdated: boolean;
  deps: string[];
}

export function sync(env: CliEnv, options?: { pull?: boolean }): SyncResult {
  const result: SyncResult = {
    pulled: false,
    installed: [],
    updated: [],
    removed: [],
    ignored: [],
    coreUpdated: false,
    deps: [],
  };

  // 1. pull (skippable; skipped automatically when the repo has no .git).
  if (options?.pull !== false && existsSync(join(env.repoRoot, ".git"))) {
    execFileSync("git", ["-C", env.repoRoot, "pull", "--ff-only"], { stdio: "inherit" });
    result.pulled = true;
  }

  const catalog = readCatalog(env.repoRoot);
  const manifest = readManifest(env);

  // 2. core.
  const coreSrc = join(env.repoRoot, catalog.core.path);
  const coreHash = hashDir(coreSrc);
  const coreDest = join(env.agentDir, catalog.core.installTo);
  if (manifest.core?.hash !== coreHash || !existsSync(coreDest)) {
    replaceDir(coreSrc, coreDest);
    manifest.core = { hash: coreHash };
    result.coreUpdated = true;
  }

  // 3. extensions: converge to the ready set.
  const ready = new Map(
    catalog.extensions.filter((ext) => ext.ready).map((ext) => [ext.name, ext]),
  );
  for (const [name, ext] of ready) {
    if (manifest.ignore.includes(name)) {
      result.ignored.push(name);
      continue;
    }
    const src = join(env.repoRoot, "extensions", name);
    if (!existsSync(src)) continue;
    const hash = hashDir(src);
    const current = manifest.extensions[name];
    const destExists = existsSync(join(env.agentDir, "extensions", name));
    if (current === undefined || !destExists) {
      installExtensionDir(src, join(env.agentDir, "extensions", name));
      manifest.extensions[name] = { hash, tier: ext.tier };
      result.installed.push(name);
    } else if (current.hash !== hash) {
      installExtensionDir(src, join(env.agentDir, "extensions", name));
      manifest.extensions[name] = { hash, tier: ext.tier };
      result.updated.push(name);
    }
  }
  for (const name of Object.keys(manifest.extensions)) {
    if (!ready.has(name)) result.removed.push(name);
  }

  const remaining = Object.keys(manifest.extensions).filter((n) => !result.removed.includes(n));
  result.deps = installDeps(env, catalog, remaining);
  patchSettings(env, remaining);
  seedProfiles(env);
  writeManifest(env, manifest);
  return result;
}

export async function syncCommand(env: CliEnv, options?: { pull?: boolean }): Promise<number> {
  const result = sync(env, options);
  // Removals go through uninstall for consistent cleanup.
  for (const name of result.removed) {
    await uninstall({ ...env, yes: true }, name);
  }
  console.log(
    `${result.pulled ? "pulled remote\n" : ""}` +
      `+${result.installed.length} installed, ~${result.updated.length} updated, ` +
      `-${result.removed.length} removed` +
      `${result.coreUpdated ? ", core updated" : ""}` +
      `${result.deps.length > 0 ? `, deps: ${result.deps.join(", ")}` : ""}` +
      `${result.ignored.length > 0 ? ` (ignored: ${result.ignored.join(", ")})` : ""}`,
  );
  return 0;
}
