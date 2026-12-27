#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { pnpm, preparePluginDependencies } from "./plugin-deps.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  throw new Error(message);
}

function isSetupMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function checkRuntime() {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  // Each floor is the first release of that line that bundles SQLite 3.51.3 (the journal's minimum).
  const supported =
    (major === 22 && (minor > 22 || (minor === 22 && patch >= 3))) ||
    (major === 24 && minor >= 15) ||
    major === 26;
  if (!supported) {
    fail(
      `Node.js >=22.22.3 <23, >=24.15.0 <25 or >=26.0.0 <27 required; found ${process.versions.node}`,
    );
  }
  // A Node built against the system SQLite (Homebrew, distributions) can carry an older one.
  const sqlite = process.versions.sqlite ?? "0";
  if (sqlite.localeCompare("3.51.3", "en", { numeric: true }) < 0) {
    fail(`SQLite 3.51.3 or newer required; found ${process.versions.sqlite ?? "unavailable"}`);
  }
}

function bundleArgument(argv) {
  // `pnpm run setup -- <args>` forwards the separator itself.
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  if (args.length === 0) return undefined;
  if (args.length !== 2 || args[0] !== "--sytui-bundle") {
    fail("usage: pnpm run setup [-- --sytui-bundle <directory>]");
  }
  return resolve(args[1]);
}

// With no public hoisting, the top level of node_modules holds exactly the root's declared
// dependencies. pnpm never removes an entry it did not create, so a package hoisted by an older
// install stays importable and hides an undeclared dependency.
function strayPackages(root) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const declared = new Set(
    Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.optionalDependencies,
    }),
  );
  const modules = join(root, "node_modules");
  const names = [];
  for (const entry of readdirSync(modules, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      for (const child of readdirSync(join(modules, entry.name)))
        names.push(`${entry.name}/${child}`);
    } else names.push(entry.name);
  }
  return names.filter((name) => !declared.has(name));
}

// Links into the pnpm store are install output and safe to drop; anything else may be someone's
// own work, so it is reported instead.
function removeStrayPackages(root) {
  const store = join(root, "node_modules", ".pnpm");
  const kept = [];
  for (const name of strayPackages(root)) {
    const path = join(root, "node_modules", name);
    const fromStore =
      lstatSync(path).isSymbolicLink() &&
      resolve(dirname(path), readlinkSync(path)).startsWith(`${store}${sep}`);
    if (fromStore) rmSync(path);
    else kept.push(name);
  }
  if (kept.length > 0) {
    fail(
      `node_modules has packages pnpm-lock.yaml does not declare: ${kept.join(", ")}; remove them`,
    );
  }
}

// Marks an installed SyTUI that a local build was unpacked over.
const LOCAL_MARKER = ".sypi-local-sytui";

// The installed package's own directory inside the pnpm store. Anything else, such as a link to a
// checkout, is refused because the caller deletes it.
function installedSytui(root) {
  const path = realpathSync(join(root, "node_modules", "@synthryn", "sytui"));
  if (!path.startsWith(`${join(realpathSync(root), "node_modules", ".pnpm")}${sep}`)) {
    fail(`refusing to replace a SyTUI outside node_modules/.pnpm: ${path}`);
  }
  return path;
}

// The published `@synthryn/sytui-<platform>` packages inside the pnpm store.
function installedNatives(root) {
  const store = join(root, "node_modules", ".pnpm");
  return readdirSync(store)
    .filter((entry) => entry.startsWith("@synthryn+sytui-"))
    .flatMap((entry) => {
      const scope = join(store, entry, "node_modules", "@synthryn");
      if (!existsSync(scope)) return [];
      return readdirSync(scope).map((name) => join(scope, name));
    });
}

// Leaves node_modules on the lockfile, replacing a local SyTUI build an earlier run unpacked.
export function installWorkspace(root = ROOT) {
  const args = ["install", "--frozen-lockfile", "--ignore-scripts"];
  if (existsSync(join(root, "node_modules", "@synthryn", "sytui", LOCAL_MARKER))) {
    // pnpm does not notice edits inside its store; only --force restores a removed package.
    rmSync(installedSytui(root), { recursive: true });
    args.push("--force");
  }
  pnpm(args, { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
  removeStrayPackages(root);
}

// Unpacks the archive `pnpm run bundle:local <directory>` wrote in a SyTUI checkout over the
// installed package.
// shortcut: keeps the npm release's dependencies; a local build that adds one needs it in package.json.
export function useLocalSytui(bundle, root = ROOT) {
  const packages = join(bundle, "packages");
  const archives = readdirSync(packages).filter((name) => name.endsWith(".tgz"));
  if (archives.length !== 1) {
    fail(`expected one SyTUI archive in ${packages}, found ${archives.length}`);
  }
  const target = installedSytui(root);
  // Removed first: pnpm may hard link these files to its global store.
  rmSync(target, { recursive: true });
  mkdirSync(target);
  // Written first, so a failed unpack is still restored by the next run.
  writeFileSync(join(target, LOCAL_MARKER), "");
  execFileSync("tar", ["-xzf", join(packages, archives[0]), "-C", target, "--strip-components=1"]);
  // The loader prefers the published platform package, whose binary does not match this build.
  if (existsSync(join(target, "dist", "native"))) {
    for (const path of installedNatives(root)) rmSync(path, { recursive: true });
  }
}

if (isSetupMain()) {
  try {
    checkRuntime();
    const bundle = bundleArgument(process.argv.slice(2));
    installWorkspace();
    if (bundle) {
      useLocalSytui(bundle);
      console.log(`setup: using the local SyTUI build in ${bundle}`);
    }
    const plugins = preparePluginDependencies();
    if (plugins.length > 0)
      console.log(`setup: installed typecheck dependencies for ${plugins.join(", ")}`);
  } catch (error) {
    console.error(`setup: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
