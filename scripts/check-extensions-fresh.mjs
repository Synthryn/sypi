#!/usr/bin/env node
/**
 * Freshness gate for the committed extension runtime files.
 *
 * The extension workspaces commit their compiled `.js` beside the `.ts`
 * source: tests import the source, while the bundled kit and npm tarballs
 * ship the compiled files. The development build mode below refreshes them
 * before `npm run build`; the check mode reruns every extension build and fails
 * when any tracked runtime file (`.js`, plus build-copied `.json` data) comes
 * out different from the tree as it stood (not from HEAD, so
 * uncommitted-but-consistent local work still passes).
 *
 * Rebuilt files whose bytes did not change get their mtimes restored: the
 * extension tiers are cache inputs to the coding-agent package build, and a
 * no-op rebuild must not force build-packages to rebuild it on the next run.
 *
 * Local runs skip rebuilds when a digest over every tracked input matches
 * package trees plus the shared tsconfigs and the lockfile that pins the
 * the digest recorded by the last fully green run. CI
 * (`CI` set) never trusts the cache; a failing run never writes it.
 *
 * Packages WITHOUT a build script hand-maintain their committed runtime, so
 * the rebuild comparison cannot cover them. For every package (buildable or
 * not) a structural check runs first, uncached: each relative import in a
 * tracked shipped `.js`/`.d.ts` must resolve to an existing file, and each
 * concrete path in package.json `files` must exist. That catches a `.ts`
 * edit that deletes a module the hand-maintained runtime still imports.
 *
 * Usage: node scripts/check-extensions-fresh.mjs [--write] [<package-dir>...]
 * With no arguments every extension package is checked; explicit directories
 * (the test's red path) are checked as given. `--write` is local-development
 * mode: it accepts changed runtime output so `npm start` can use the checkout.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Inputs outside the package trees that steer every extension build. */
const SHARED_BUILD_INPUTS = ["tsconfig.json", "tsconfig.base.json", "package-lock.json"];
const CACHE_PATH =
  process.env.SYPI_EXTENSIONS_FRESH_CACHE ?? join(ROOT, ".cache", "extensions-fresh.hash");
const CACHE_TRUSTED = process.env.CI === undefined || process.env.CI === "";

function hasBuildScript(dir) {
  const manifestPath = join(dir, "package.json");
  if (!existsSync(manifestPath)) return false;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    return typeof manifest.scripts?.build === "string";
  } catch {
    return false;
  }
}

function extensionPackages(args) {
  if (args.length > 0) return args.map((arg) => resolve(ROOT, arg));
  const dirs = [];
  for (const tier of ["core", "optional"]) {
    const tierDir = join(ROOT, "packages", "extensions", tier);
    for (const entry of readdirSync(tierDir, { withFileTypes: true })) {
      const packageDir = join(tierDir, entry.name);
      if (entry.isDirectory() && existsSync(join(packageDir, "package.json"))) {
        dirs.push(packageDir);
      }
    }
  }
  return dirs;
}

/** Tracked files under one package matching the given git pathspecs. */
function trackedFiles(dir, patterns) {
  const listed = execFileSync("git", ["ls-files", "-z", "--", ...patterns], {
    cwd: dir,
    encoding: "utf8",
  });
  return listed.split("\0").filter((path) => path !== "");
}

/**
 * Tracked runtime under one package: the compiled `.js` plus any tracked
 * `.json` a build regenerates (sypi-slop copies `src/rules` into
 * `runtime/rules`, which ships in the committed runtime like the `.js`
 * does). Tracked files a build never rewrites compare hash-equal and pass.
 */
function trackedRuntimeFiles(dir) {
  return trackedFiles(dir, ["*.js", "*.json"]);
}

/**
 * Relative specifiers in static `import`/`export ... from` clauses (first
 * branch) plus side-effect and dynamic `import(...)` forms (second branch).
 * Shipped files are compiled output, so these shapes cover what tsc emits.
 */
const RELATIVE_IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s[^"']*?from\s*["'](\.{1,2}\/[^"']+)["']|(?:^|[\s;])import\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

/**
 * Structural soundness of the shipped tree, independent of any build script:
 * every relative import in a tracked `.js`/`.d.ts` must resolve to a file
 * that exists, and every concrete (non-glob) package.json `files` entry must
 * exist. This is the only guard for packages whose committed runtime is
 * hand-maintained, where the rebuild comparison above cannot run.
 *
 * A file can be git-tracked (so `trackedFiles` lists it) yet absent from the
 * working tree. A file deleted without `git rm`, edited by another agent, or
 * unreadable due to permissions produces a failure line here
 * instead of an uncaught exception: this check exists to report exactly
 * this kind of drift, so it must not crash on the condition it detects.
 */
function structuralFailures(dir) {
  const name = relative(ROOT, dir);
  const failures = [];
  for (const file of trackedFiles(dir, ["*.js", "*.d.ts"])) {
    let source;
    try {
      source = readFileSync(join(dir, file), "utf8");
    } catch (error) {
      const reason =
        error.code === "ENOENT" ? "missing" : `unreadable (${error.code ?? error.message})`;
      failures.push(
        `tracked runtime file ${reason} in ${name}: ${file}` +
          ` — restore it from git (git restore ${file}) or rebuild the runtime (npm --prefix ${name} run build)`,
      );
      continue;
    }
    for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
      const specifier = match[1] ?? match[2];
      if (!existsSync(join(dir, dirname(file), specifier))) {
        failures.push(
          `dangling relative import in ${name}/${file}: "${specifier}"` +
            ` — fix the import to name an existing file, or rebuild the runtime (npm --prefix ${name} run build)`,
        );
      }
    }
  }
  const manifestPath = join(dir, "package.json");
  if (existsSync(manifestPath)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      manifest = undefined;
    }
    const entries = Array.isArray(manifest?.files) ? manifest.files : [];
    for (const entry of entries) {
      if (typeof entry !== "string" || /[*?[\]{}!]/.test(entry)) continue;
      if (!existsSync(join(dir, entry))) {
        failures.push(
          `package.json files entry missing in ${name}: ${entry}` +
            " — remove the entry from files or create the file",
        );
      }
    }
  }
  return failures;
}

/** Every file and directory in the package tree, node_modules excluded. */
function walk(dir, files = new Map(), dirs = new Map(), base = dir) {
  const stat = statSync(dir);
  dirs.set(relative(base, dir), { atime: stat.atime, mtime: stat.mtime });
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path, files, dirs, base);
    } else if (entry.isFile()) {
      const fileStat = statSync(path);
      files.set(relative(base, path), {
        hash: createHash("sha256").update(readFileSync(path)).digest("hex"),
        atime: fileStat.atime,
        mtime: fileStat.mtime,
      });
    }
  }
  return { files, dirs };
}

function runBuild(dir) {
  return new Promise((resolvePromise) => {
    // Windows resolves `npm` to npm.cmd, which Node refuses to spawn without
    // a shell (CVE-2024-27980 hardening); elsewhere the direct spawn stays.
    const child = spawn("npm", ["--prefix", dir, "run", "build"], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolvePromise({ dir, code: 1, output: error.message }));
    child.on("close", (code) => resolvePromise({ dir, code: code ?? 1, output }));
  });
}

/** Restore mtimes on everything the rebuild rewrote without changing bytes. */
function restoreUnchanged(dir, before) {
  const after = walk(dir);
  for (const [path, snapshot] of before.files) {
    const rebuilt = after.files.get(path);
    if (rebuilt !== undefined && rebuilt.hash === snapshot.hash) {
      utimesSync(join(dir, path), snapshot.atime, snapshot.mtime);
    }
  }
  for (const [path, snapshot] of before.dirs) {
    if (after.dirs.has(path)) utimesSync(join(dir, path), snapshot.atime, snapshot.mtime);
  }
  return after;
}

/**
 * One digest over everything that can change a build's output: every file of
 * every checked package (path + content hash, so the committed runtime is
 * covered too) and the shared build inputs. The package list is part of the
 * key, so a targeted run can never satisfy a full run's cache.
 */
function inputDigest(packages, snapshots) {
  const digest = createHash("sha256");
  for (const dir of packages.toSorted((a, b) => a.localeCompare(b))) {
    digest.update(`package:${relative(ROOT, dir)}\0`);
    const { files } = snapshots.get(dir);
    for (const path of [...files.keys()].toSorted((a, b) => a.localeCompare(b))) {
      digest.update(`${path}\0${files.get(path).hash}\0`);
    }
  }
  for (const input of SHARED_BUILD_INPUTS) {
    const path = join(ROOT, input);
    if (!existsSync(path)) continue;
    digest.update(`shared:${input}\0`);
    digest.update(createHash("sha256").update(readFileSync(path)).digest("hex"));
    digest.update("\0");
  }
  return digest.digest("hex");
}

function cachedDigest() {
  try {
    return readFileSync(CACHE_PATH, "utf8").trim();
  } catch {
    return undefined;
  }
}

function elapsedSeconds(startedAt) {
  return `${((performance.now() - startedAt) / 1000).toFixed(1)}s`;
}

async function main() {
  const startedAt = performance.now();
  const args = process.argv.slice(2);
  const writeRuntime = args[0] === "--write";
  const targetArgs = writeRuntime ? args.slice(1) : args;
  if (writeRuntime && process.env.CI !== undefined && process.env.CI !== "") {
    console.error("extensions-fresh: --write is for local development; unset CI before rerunning");
    process.exit(2);
  }
  const targets = extensionPackages(targetArgs);
  if (targets.length === 0) {
    console.error(
      "extensions-fresh: no extension packages found" +
        " — restore the extension tiers (packages/extensions/core and optional)",
    );
    process.exit(2);
  }

  // Structural check first, every run — it is the only coverage for
  // build-script-less packages, so it never hides behind the digest cache.
  let structural = 0;
  for (const dir of targets) {
    // A concurrent agent can remove the whole package tree between
    // `extensionPackages` listing it and the check running; treat that (or
    // any other failure this function did not anticipate) as a finding for
    // this package rather than aborting every other package's check.
    let failures;
    try {
      failures = structuralFailures(dir);
    } catch (error) {
      failures = [
        `structural check failed in ${relative(ROOT, dir)}: ${error.message}` +
          " — fix the reported problem and rerun npm run check:extensions",
      ];
    }
    for (const failure of failures) {
      console.error(`extensions-fresh: ${failure}`);
      structural += 1;
    }
  }
  if (structural > 0) {
    console.error(
      `extensions-fresh: ${structural} structural failure(s) in shipped extension files`,
    );
    process.exit(1);
  }

  const packages = targets.filter(hasBuildScript);
  if (packages.length === 0) {
    if (targetArgs.length === 0) {
      console.error(
        "extensions-fresh: no buildable extension packages found" +
          " — restore the packages' build scripts and rerun npm run check:extensions",
      );
      process.exit(2);
    }
    console.log(
      `extensions-fresh: ${targets.length} package(s) structurally sound (nothing to rebuild) ` +
        `in ${elapsedSeconds(startedAt)}`,
    );
    return;
  }

  const snapshots = new Map(packages.map((dir) => [dir, walk(dir)]));
  const digest = inputDigest(packages, snapshots);
  if (CACHE_TRUSTED && cachedDigest() === digest) {
    console.log(
      `extensions-fresh: ${packages.length} package(s) fresh — inputs unchanged since the ` +
        `last verified run — in ${elapsedSeconds(startedAt)}`,
    );
    return;
  }

  const queue = [...packages];
  const results = [];
  async function pump() {
    while (queue.length > 0) {
      results.push(await runBuild(queue.shift()));
    }
  }
  const limit = Math.min(queue.length, Math.max(1, availableParallelism() - 1));
  await Promise.all(Array.from({ length: limit }, pump));

  let failures = 0;
  const finalSnapshots = new Map(snapshots);
  for (const result of results) {
    const name = relative(ROOT, result.dir);
    if (result.code !== 0) {
      console.error(
        `extensions-fresh: ${name} build failed (exit ${result.code})` +
          ` — fix the build error in ${name}, then rerun npm run check:extensions`,
      );
      process.stderr.write(result.output);
      failures += 1;
      continue;
    }
    const before = snapshots.get(result.dir);
    const after = restoreUnchanged(result.dir, before);
    finalSnapshots.set(result.dir, after);
    const stale = trackedRuntimeFiles(result.dir).filter((path) => {
      const previous = before.files.get(path);
      const rebuilt = after.files.get(path);
      return previous === undefined || rebuilt === undefined || previous.hash !== rebuilt.hash;
    });
    if (stale.length > 0) {
      if (writeRuntime) {
        console.log(`extensions-fresh: updated runtime in ${name}: ${stale.join(", ")}`);
      } else {
        console.error(
          `extensions-fresh: stale committed runtime in ${name}: ${stale.join(", ")} ` +
            `(run \`npm --prefix ${name} run build\` and commit the result)`,
        );
        failures += 1;
      }
    }
  }

  if (failures > 0) {
    console.error(`extensions-fresh: ${failures} of ${packages.length} package(s) not fresh`);
    process.exit(1);
  }
  if (CACHE_TRUSTED) {
    mkdirSync(dirname(CACHE_PATH), { recursive: true });
    writeFileSync(CACHE_PATH, `${inputDigest(packages, finalSnapshots)}\n`);
  }
  console.log(
    `extensions-fresh: ${packages.length} package(s) rebuilt${writeRuntime ? " for development" : " with no runtime drift"} ` +
      `in ${elapsedSeconds(startedAt)}`,
  );
}

await main();
