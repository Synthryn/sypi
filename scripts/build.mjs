#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
import { writeTailwindSnapshots } from "./tailwind-snapshots.mjs";
import { settingTexts } from "./setting-texts.mjs";
import { needsShell } from "./plugin-deps.mjs";
import { workerUrl } from "./worker-url.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const PACKAGE_DESTINATION = join(ROOT, ".cache", "package");
const PERF_MODULES = join(ROOT, ".cache", "perf-modules", "apps", "sypi");
// Windows cannot start the `.bin` shim without a shell.
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: needsShell(command),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function rewriteWorkerUrl() {
  // TypeScript rewrites imports, but leaves a worker URL string unchanged.
  for (const [module, worker] of [
    ["storage/journal", "journal-worker"],
    ["plugins/thread-placement", "worker-bootstrap"],
  ]) {
    const file = join(DIST, `packages/runtime/src/${module}.js`);
    const sourceUrl = `new URL("./${worker}.ts", import.meta.url)`;
    const emittedUrl = `new URL("./${worker}.js", import.meta.url)`;
    const output = readFileSync(file, "utf8");
    const sourceCount = output.split(sourceUrl).length - 1;
    const emittedCount = output.split(emittedUrl).length - 1;

    if (sourceCount === 1 && emittedCount === 0) {
      writeFileSync(file, output.replace(sourceUrl, emittedUrl));
    } else if (sourceCount !== 0 || emittedCount !== 1) {
      throw new Error(`unexpected emitted ${worker} URL; refusing to pack invalid output`);
    }
  }
}

// The release workflow sets SYPI_RELEASE=1; every other build says which commit it came from.
function devSha() {
  if (process.env.SYPI_RELEASE === "1") return '""';
  const head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  return JSON.stringify(head.status === 0 ? head.stdout.trim() : "unknown");
}

// The client ships as one entry plus lazy chunks (settings, library, fixtures... load on demand)
// instead of ~600 files; dependencies stay external. It replaces tsc's output of apps/sypi and
// stays at the same path so `bin` and the launcher keep working.
async function bundleClient() {
  const out = join(DIST, "apps", "sypi", "src");
  // tsc's per-module output moves out of the package so the in-process perf scenarios can still
  // import single modules without shipping them.
  rmSync(join(PERF_MODULES, "..", ".."), { recursive: true, force: true });
  mkdirSync(dirname(PERF_MODULES), { recursive: true });
  renameSync(join(DIST, "apps", "sypi"), PERF_MODULES);
  // Its relative imports reach the other packages, which stay in dist.
  symlinkSync(join(DIST, "packages"), join(PERF_MODULES, "..", "..", "packages"));
  const { SETTINGS } = await import(
    pathToFileURL(join(PERF_MODULES, "src", "config", "definitions.js"))
  );
  const bundle = await rolldown({
    input: {
      main: join(ROOT, "apps", "sypi", "src", "main.ts"),
      // Started as a worker thread by the diagram renderer, so it must be a file of its own.
      "diagram-worker": join(
        ROOT,
        "apps",
        "sypi",
        "src",
        "features",
        "diagrams",
        "engine",
        "worker.ts",
      ),
    },
    platform: "node",
    external: [/^[^./]/u],
    // `sypi --gc` opens the runtime journal in-process, and the journal runs its database in a worker.
    plugins: [
      settingTexts(SETTINGS.definitions),
      workerUrl({
        module: join(ROOT, "packages", "runtime", "src", "storage", "journal.ts"),
        worker: join(ROOT, "packages", "runtime", "src", "storage", "journal-worker.ts"),
        fileName: "journal-worker.js",
      }),
    ],
    // The import source comes from tsconfig.
    transform: { jsx: { runtime: "automatic" }, define: { SYPI_DEV_SHA: devSha() } },
    logLevel: "warn",
  });
  await bundle.write({
    dir: out,
    format: "esm",
    // Escaped strings and no doc comments keep each script one byte per character in V8, ~3 MB less.
    charset: "ascii",
    comments: { jsdoc: false },
    sourcemap: true,
    entryFileNames: "[name].js",
    chunkFileNames: "chunks/[name]-[hash].js",
  });
  await bundle.close();
  chmodSync(join(out, "main.js"), 0o755);
  // Per-theme precompiled stylesheets; the client falls back to compiling live without a match.
  await writeTailwindSnapshots({
    clientDirectory: out,
    moduleDirectory: join(PERF_MODULES, "src"),
  });
}

function packPath() {
  const { name, version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  // pnpm pack flattens a scoped name: @synthryn/sypi -> synthryn-sypi.
  return join(PACKAGE_DESTINATION, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);
}

function pack() {
  run("pnpm", ["pack", "--pack-destination", ".cache/package", "--ignore-scripts"]);
}

try {
  if (existsSync(DIST)) {
    if (!lstatSync(DIST).isDirectory())
      throw new Error("dist must be a generated directory, not a file or symlink");
    rmSync(DIST, { recursive: true });
  }
  mkdirSync(PACKAGE_DESTINATION, { recursive: true });
  run(process.execPath, [TSC, "-p", "tsconfig.build.json"]);
  run(process.execPath, [TSC, "-p", "tsconfig.sdk.json"]);
  rewriteWorkerUrl();
  await bundleClient();
  mkdirSync(join(DIST, "catalog"), { recursive: true });
  writeFileSync(
    join(DIST, "catalog/packages.json"),
    readFileSync(join(ROOT, "catalog/packages.json")),
  );
  writeFileSync(
    join(DIST, "catalog/bundles.json"),
    readFileSync(join(ROOT, "catalog/bundles.json")),
  );
  pack();
  const archive = packPath();
  if (!existsSync(archive)) throw new Error(`pnpm pack did not create ${archive}`);
  // Installs refuse an archive that no longer matches its pin, so each build refreshes the stale
  // ones; plugins build against the archive packed above.
  run(process.execPath, ["scripts/catalog.mjs", "--stale"]);
  console.log(`build: ${resolve(archive)}`);
} catch (error) {
  console.error(`build: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
