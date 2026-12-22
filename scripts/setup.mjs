#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants as fsConstants,
  closeSync,
  fchmodSync,
  existsSync,
  fstatSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preparePluginDependencies } from "./plugin-deps.mjs";

// The pin is the qualified SyTUI archive set: the exact source commit and the digest of the
// manifest that lists every archive hash.
export const PINS = [
  {
    // sytui-0.0.0.tgz sha256 5c93cda96455ba759f22faf0c225351d4ddb026d6c864ca97bbdfa821505f001
    revision: "7ce8b2592e5b5d50da70e46fe9d5a374d70a0432",
    manifestSha256: "f7929341986170a71f250675fbc7c8ad5b4e5d604c0d25672ed5c96e4453b0db",
    packages: new Set(["sytui"]),
  },
];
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

function readSetupSnapshot(path, encoding) {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(`refusing non-regular setup input: ${path}`);
    return { bytes: readFileSync(fd, encoding), mode: stat.mode };
  } finally {
    closeSync(fd);
  }
}

export function readSetupInput(path, encoding) {
  return readSetupSnapshot(path, encoding).bytes;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function archiveName(name, version) {
  return `packages/${name}-${version}.tgz`;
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
  if (args.length !== 2 || args[0] !== "--sytui-bundle") {
    fail("usage: pnpm run setup -- --sytui-bundle <qualified-archive-directory>");
  }
  return resolve(args[1]);
}

function verifyBundle(bundle) {
  const manifestPath = join(bundle, "manifest.json");
  const manifestBytes = readSetupInput(manifestPath);
  const pin = PINS.find((candidate) => candidate.manifestSha256 === sha256(manifestBytes));
  if (!pin) fail("manifest.json SHA-256 does not match any pin");
  const { manifestSha256, revision, packages } = pin;
  if (
    readSetupInput(`${manifestPath}.sha256`, "utf8").trim() !== `${manifestSha256}  manifest.json`
  ) {
    fail("manifest.json.sha256 does not match pin");
  }

  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest.schemaVersion !== "0.1" || manifest.sourceRevision !== revision) {
    fail("SyTUI manifest source revision or schema does not match pin");
  }
  if (!Array.isArray(manifest.packages) || manifest.packages.length !== packages.size) {
    fail("SyTUI manifest package set does not match pin");
  }

  const seen = new Set();
  for (const entry of manifest.packages) {
    const expectedArchive = archiveName(entry.name, entry.version);
    if (seen.has(entry.name) || entry.archive !== expectedArchive) {
      fail(`unexpected or duplicate SyTUI archive entry: ${entry.name}`);
    }
    seen.add(entry.name);

    const archivePath = join(bundle, entry.archive);
    const bytes = readSetupInput(archivePath);
    if (bytes.byteLength !== entry.bytes || sha256(bytes) !== entry.sha256) {
      fail(`SyTUI archive does not match manifest: ${entry.archive}`);
    }
    // Metadata must come from the hashed snapshot, not a second open of the mutable source.
    const packageJson = execFileSync("tar", ["-xzOf", "-", "package/package.json"], {
      input: bytes,
      encoding: "utf8",
      maxBuffer: 1_048_576,
    });
    if (sha256(packageJson) !== entry.packageJsonSha256) {
      fail(`SyTUI package metadata does not match manifest: ${entry.archive}`);
    }
    const metadata = JSON.parse(packageJson);
    if (metadata.name !== entry.name || metadata.version !== entry.version) {
      fail(`SyTUI package identity does not match manifest: ${entry.archive}`);
    }
  }
  for (const name of packages) {
    if (!seen.has(name)) fail(`required SyTUI package missing from manifest: ${name}`);
  }
  if (seen.size !== packages.size) {
    fail("SyTUI archive set does not match the qualified input bundle");
  }
  return { manifest, pin };
}

export function materialize(bundle, manifest, pin = PINS[0]) {
  const target = join(ROOT, ".cache", "sytui", pin.revision, "packages");
  mkdirSync(target, { recursive: true });
  for (const entry of manifest.packages) {
    if (!pin.packages.has(entry.name)) continue;
    const source = join(bundle, entry.archive);
    const destination = join(target, entry.archive.slice("packages/".length));
    if (existsSync(destination)) {
      if (!lstatSync(destination).isFile()) fail(`refusing to overwrite non-file: ${destination}`);
      const existing = readSetupInput(destination);
      if (existing.byteLength !== entry.bytes || sha256(existing) !== entry.sha256) {
        fail(`refusing to overwrite a different prepared archive: ${destination}`);
      }
      continue;
    }
    const snapshot = readSetupSnapshot(source);
    if (snapshot.bytes.byteLength !== entry.bytes || sha256(snapshot.bytes) !== entry.sha256) {
      fail(`SyTUI archive does not match manifest: ${entry.archive}`);
    }
    const staging = mkdtempSync(join(target, ".prepare-"));
    const temporary = join(staging, "archive");
    try {
      const fd = openSync(temporary, "wx", snapshot.mode);
      try {
        writeFileSync(fd, snapshot.bytes);
        fchmodSync(fd, snapshot.mode);
      } finally {
        closeSync(fd);
      }
      linkSync(temporary, destination);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  return target;
}

// pnpm names a tarball dependency's store directory after its path, so the resolved
// node_modules/sytui records which prepared archive the install actually used.
function installedSytui(root) {
  try {
    const path = realpathSync(join(root, "node_modules", "sytui"));
    return /\+\.cache\+sytui\+([0-9a-f]{40})\+packages\+/u.exec(path)?.[1] ?? path;
  } catch {
    return "missing";
  }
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
      resolve(dirname(path), readlinkSync(path)).startsWith(`${store}/`);
    if (fromStore) rmSync(path);
    else kept.push(name);
  }
  if (kept.length > 0) {
    fail(
      `node_modules has packages pnpm-lock.yaml does not declare: ${kept.join(", ")}; remove them`,
    );
  }
}

// Leaves node_modules on the lockfile and the pin, or throws naming the mismatch: preparing
// the archives alone used to succeed while every run still loaded the previous SyTUI.
export function installWorkspace(pin = PINS[0], root = ROOT) {
  const lockfile = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
  if (!lockfile.includes(`.cache/sytui/${pin.revision}/packages/`)) {
    fail(`pnpm-lock.yaml does not use the pinned SyTUI ${pin.revision}`);
  }
  const stamp = join(root, ".cache", "install", "pnpm-lock.sha256");
  const lockHash = sha256(lockfile);
  const installed = () => installedSytui(root) === pin.revision;
  if (installed() && existsSync(stamp) && readFileSync(stamp, "utf8") === lockHash) {
    removeStrayPackages(root);
    return false;
  }
  try {
    execFileSync("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit"],
    });
  } catch (error) {
    fail(
      `pnpm install --frozen-lockfile failed, so node_modules may not match pnpm-lock.yaml (SyTUI installed: ${installedSytui(root)}, pinned: ${pin.revision}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!installed()) {
    fail(
      `pnpm install left node_modules on SyTUI ${installedSytui(root)}, not the pinned ${pin.revision}`,
    );
  }
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, lockHash);
  removeStrayPackages(root);
  return true;
}

if (isSetupMain()) {
  try {
    checkRuntime();
    const bundle = bundleArgument(process.argv.slice(2));
    const { manifest, pin } = verifyBundle(bundle);
    const target = materialize(bundle, manifest, pin);
    console.log(
      `setup: verified SyTUI ${pin.revision}; prepared ${pin.packages.size} pinned archives`,
    );
    console.log(`setup: ${resolve(target)}`);
    if (installWorkspace(pin))
      console.log(`setup: installed node_modules for SyTUI ${pin.revision}`);
    const plugins = preparePluginDependencies();
    if (plugins.length > 0)
      console.log(`setup: installed typecheck dependencies for ${plugins.join(", ")}`);
  } catch (error) {
    console.error(`setup: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
