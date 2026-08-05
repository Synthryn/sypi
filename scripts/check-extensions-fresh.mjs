#!/usr/bin/env node
/**
 * Freshness gate for the committed extension runtime files.
 *
 * The extension workspaces commit their compiled `.js` beside the `.ts`
 * source: tests import the source, while the bundled kit and npm tarballs
 * ship the compiled files. Nothing else rebuilds them — build-packages.mjs
 * deliberately omits the extension workspaces — so an edited `.ts` without
 * the manual rebuild would ship stale runtime green. This step reruns every
 * extension build and fails when any tracked `.js` comes out different from
 * the tree as it stood (not from HEAD, so uncommitted-but-consistent local
 * work still passes).
 *
 * Rebuilt files whose bytes did not change get their mtimes restored: the
 * extension tiers are cache inputs to the coding-agent package build, and a
 * no-op rebuild must not force build-packages to rebuild it on the next run.
 *
 * Local runs skip the rebuilds when a digest over every tracked input — the
 * package trees plus the shared tsconfigs and the lockfile that pins the
 * toolchain — matches the digest recorded by the last fully green run. CI
 * (`CI` set) never trusts the cache; a failing run never writes it.
 *
 * Usage: node scripts/check-extensions-fresh.mjs [<package-dir>...]
 * With no arguments every extension package with a build script is checked;
 * explicit directories (the test's red path) are checked as given.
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

function buildablePackages(args) {
  if (args.length > 0) return args.map((arg) => resolve(ROOT, arg));
  const dirs = [];
  for (const tier of ["core", "optional"]) {
    const tierDir = join(ROOT, "packages", "extensions", tier);
    for (const entry of readdirSync(tierDir, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(join(tierDir, entry.name));
    }
  }
  return dirs.filter(hasBuildScript);
}

/** Tracked `.js` under one package: the committed runtime this gate protects. */
function trackedRuntimeFiles(dir) {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "*.js"], {
    cwd: dir,
    encoding: "utf8",
  });
  return listed.split("\0").filter((path) => path !== "");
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
  const packages = buildablePackages(process.argv.slice(2));
  if (packages.length === 0) {
    console.error("extensions-fresh: no buildable extension packages found");
    process.exit(2);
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
  for (const result of results) {
    const name = relative(ROOT, result.dir);
    if (result.code !== 0) {
      console.error(`extensions-fresh: ${name} build failed (exit ${result.code})`);
      process.stderr.write(result.output);
      failures += 1;
      continue;
    }
    const before = snapshots.get(result.dir);
    const after = restoreUnchanged(result.dir, before);
    const stale = trackedRuntimeFiles(result.dir).filter((path) => {
      const previous = before.files.get(path);
      const rebuilt = after.files.get(path);
      return previous === undefined || rebuilt === undefined || previous.hash !== rebuilt.hash;
    });
    if (stale.length > 0) {
      console.error(
        `extensions-fresh: stale committed runtime in ${name}: ${stale.join(", ")} ` +
          `(run \`npm --prefix ${name} run build\` and commit the result)`,
      );
      failures += 1;
    }
  }

  if (failures > 0) {
    console.error(`extensions-fresh: ${failures} of ${packages.length} package(s) not fresh`);
    process.exit(1);
  }
  if (CACHE_TRUSTED) {
    mkdirSync(dirname(CACHE_PATH), { recursive: true });
    writeFileSync(CACHE_PATH, `${digest}\n`);
  }
  console.log(
    `extensions-fresh: ${packages.length} package(s) rebuilt with no runtime drift ` +
      `in ${elapsedSeconds(startedAt)}`,
  );
}

await main();
