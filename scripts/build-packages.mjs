#!/usr/bin/env node
/**
 * Build the workspace packages, skipping a package only when its outputs
 * are provably fresh: every required dist output exists and no input (src,
 * package.json, build config, copied assets, dependency dist) is newer than
 * the newest required output. Anything else — missing output, touched
 * input, unknown state — builds, so a stale gate can never go green by
 * accident. The dependency dist inputs make a rebuilt dependency cascade
 * into its dependents, mirroring what an unconditional full build does.
 *
 * The check is mtime-only: no hash or marker files, so `clean` (which
 * removes dist) always forces a rebuild and the decision stays transparent
 * in `ls -l`. Directory inputs are walked recursively; nested `node_modules`
 * are skipped because the bundled-extensions kit never ships them
 * (bundle-extensions.ts SKIP_DIRS) and their mtimes churn on every install.
 *
 * The coding-agent inputs carry the whole copied-assets surface: the core
 * and optional extension tiers (the bundled kit's source), the bundle and
 * binary staging scripts, the root notice, and the unpdf package staged
 * into the kit's own node_modules. A stale kit can never be skipped as
 * fresh, because any of those inputs newer than the staged kit rebuilds it.
 *
 * The build order below is load-bearing: coding-agent resolves
 * @synthryn/sypi-* types from sibling dist trees (tsconfig.build.json
 * paths), and the copied-asset steps (ai providers/data, storage
 * migrations, coding-agent bundled-extensions kit) must run whenever their
 * source is newer.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A path to stat: a file, or a directory walked recursively (max mtime). */
function newestMtime(path) {
  const stat = statSync(path);
  if (stat.isDirectory()) {
    let newest = stat.mtimeMs;
    for (const entry of readdirSync(path)) {
      if (entry === "node_modules") continue;
      newest = Math.max(newest, newestMtime(join(path, entry)));
    }
    return newest;
  }
  return stat.mtimeMs;
}

/** True when a package's dist can be trusted without rebuilding. */
function isFresh({ inputs, outputs }) {
  for (const output of outputs) {
    if (!existsSync(output)) return false;
  }
  const newestInput = Math.max(...inputs.map(newestMtime));
  const oldestOutput = Math.min(...outputs.map(newestMtime));
  return newestInput <= oldestOutput;
}

const PACKAGES = [
  {
    dir: "packages/tui",
    inputs: [
      "packages/tui/src",
      "packages/tui/package.json",
      "packages/tui/tsconfig.build.json",
      "tsconfig.base.json",
    ],
    outputs: ["packages/tui/dist/index.js", "packages/tui/dist/index.d.ts"],
  },
  {
    dir: "packages/ai",
    // build:offline is the offline validation build; ai's `build` alias is a
    // network-free wrapper, but naming the offline script explicitly keeps the
    // gate's no-network-path guarantee visible in the runner itself.
    script: "build:offline",
    inputs: [
      "packages/ai/src",
      "packages/ai/package.json",
      "packages/ai/tsconfig.build.json",
      "packages/ai/scripts/generate-models.ts",
      "packages/ai/scripts/check-model-data.ts",
      "tsconfig.base.json",
    ],
    outputs: [
      "packages/ai/dist/index.js",
      "packages/ai/dist/index.d.ts",
      "packages/ai/dist/providers/data/amazon-bedrock.json",
    ],
  },
  {
    dir: "packages/agent",
    inputs: [
      "packages/agent/src",
      "packages/agent/package.json",
      "packages/agent/tsconfig.build.json",
      "packages/ai/dist",
      "tsconfig.base.json",
    ],
    outputs: ["packages/agent/dist/index.js", "packages/agent/dist/index.d.ts"],
  },
  {
    dir: "packages/storage/sqlite-node",
    inputs: [
      "packages/storage/sqlite-node/src",
      "packages/storage/sqlite-node/package.json",
      "packages/storage/sqlite-node/tsconfig.build.json",
      "packages/storage/sqlite-node/scripts/prepare-dist.mjs",
      "packages/agent/dist",
      "packages/ai/dist",
      "tsconfig.base.json",
    ],
    outputs: [
      "packages/storage/sqlite-node/dist/index.js",
      "packages/storage/sqlite-node/dist/index.d.ts",
      "packages/storage/sqlite-node/dist/sqlite/migrations/001_initial.sql",
    ],
  },
  {
    dir: "packages/coding-agent",
    inputs: [
      "packages/coding-agent/src",
      "packages/coding-agent/package.json",
      "packages/coding-agent/tsconfig.build.json",
      "packages/coding-agent/tsconfig.examples.json",
      "scripts/bundle-extensions.ts",
      "scripts/build-binaries.ts",
      "packages/extensions/core",
      "packages/extensions/optional",
      "node_modules/unpdf",
      "THIRD-PARTY-NOTICES",
      "packages/tui/dist",
      "packages/ai/dist",
      "packages/agent/dist",
      "packages/storage/sqlite-node/dist",
      "tsconfig.base.json",
    ],
    outputs: [
      "packages/coding-agent/dist/cli.js",
      "packages/coding-agent/dist/index.js",
      "packages/coding-agent/dist/extension-api.js",
      "packages/coding-agent/dist/core/catalog/index.json",
      "packages/coding-agent/dist/modes/interactive/theme/dark.json",
      "packages/coding-agent/dist/core/export-html/template.html",
      "packages/coding-agent/dist/bundled-extensions/package.json",
    ],
  },
  {
    dir: "packages/server",
    inputs: [
      "packages/server/src",
      "packages/server/package.json",
      "packages/server/tsconfig.build.json",
      "packages/coding-agent/dist",
      "tsconfig.base.json",
    ],
    outputs: ["packages/server/dist/cli.js", "packages/server/dist/index.js"],
  },
];

let failures = 0;
for (const pkg of PACKAGES) {
  const absolute = {
    inputs: pkg.inputs.map((p) => resolve(ROOT, p)),
    outputs: pkg.outputs.map((p) => resolve(ROOT, p)),
  };
  const buildable = absolute.inputs.every((p) => {
    if (!existsSync(p)) {
      console.error(
        `build-packages: input missing for ${pkg.dir}: ${p}` +
          ` — restore the missing input (reinstall dependencies or rebuild the package that produces it)`,
      );
      return false;
    }
    return true;
  });
  if (!buildable) {
    failures += 1;
    continue;
  }
  if (isFresh(absolute)) {
    console.log(`build-packages: cached: ${pkg.dir}`);
    continue;
  }
  console.log(`build-packages: built: ${pkg.dir}`);
  // Windows resolves `npm` to npm.cmd, which Node refuses to spawn without a
  // shell (CVE-2024-27980 hardening); elsewhere the direct spawn stays.
  const result = spawnSync("npm", ["--prefix", pkg.dir, "run", pkg.script ?? "build"], {
    stdio: "inherit",
    cwd: ROOT,
    shell: process.platform === "win32",
  });
  // A spawn that never started reports through `error` with a null status.
  if (result.error !== undefined) {
    console.error(
      `build-packages: ${pkg.dir} build failed to start (${result.error.message})` +
        " — fix the environment error, then rerun npm run build:packages",
    );
    failures += 1;
    break;
  }
  if (result.status !== 0) {
    console.error(
      `build-packages: ${pkg.dir} build failed (exit ${result.status})` +
        ` — fix the build error in ${pkg.dir}, then rerun npm run build:packages`,
    );
    failures += 1;
    break;
  }
}

if (failures > 0) {
  process.exit(1);
}
console.log("build-packages: all packages built or fresh");
