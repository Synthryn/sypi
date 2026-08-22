#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGES_ROOT = join(ROOT, "packages");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
export const PACK_SMOKE_COMMAND_TIMEOUT_MS = 120_000;

export const PUBLIC_PACKAGE_NAMES = Object.freeze([
  "@sytui/spec",
  "@sytui/core",
  "@sytui/controllers",
  "@sytui/jsx",
  "@sytui/primitives",
  "@sytui/host-node",
  "@sytui/ui",
  "sytui",
]);

export const REQUIRED_PUBLIC_IMPORTS = Object.freeze([
  "@sytui/spec",
  "@sytui/core",
  "@sytui/ui",
  "sytui",
]);

function packageEntries() {
  const entries = new Map();
  for (const entry of readdirSync(PACKAGES_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || (entry.name !== "sytui" && !entry.name.startsWith("sytui-"))) {
      continue;
    }
    const directory = join(PACKAGES_ROOT, entry.name);
    const manifestPath = join(directory, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest.name !== "string")
      throw new Error(`missing package name in ${manifestPath}`);
    entries.set(manifest.name, { directory, manifest });
  }
  return entries;
}

export function packageBuildOrder(packageNames = PUBLIC_PACKAGE_NAMES, entries = packageEntries()) {
  const visiting = new Set();
  const visited = new Set();
  const order = [];

  function visit(name) {
    if (visited.has(name)) return;
    const entry = entries.get(name);
    if (entry === undefined) throw new Error(`missing local SyTUI package ${name}`);
    if (visiting.has(name)) throw new Error(`SyTUI package dependency cycle at ${name}`);
    visiting.add(name);
    for (const dependency of Object.keys(entry.manifest.dependencies ?? {})) {
      if (entries.has(dependency)) visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  for (const name of packageNames) visit(name);
  return order;
}

function createTemporaryDirectory() {
  const candidates =
    process.platform === "win32" ? [tmpdir()] : [process.env.TMPDIR, "/tmp", tmpdir()];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || candidate.length === 0) continue;
    try {
      return mkdtempSync(join(candidate, "sytui-pack-"));
    } catch {
      // Try the next system temporary location when a runner's TMPDIR is not writable.
    }
  }
  throw new Error("unable to create a temporary SyTUI packing directory");
}

function commandEnvironment(cacheDirectory, userConfigPath) {
  return {
    ...process.env,
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
    npm_config_userconfig: userConfigPath,
  };
}

function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeoutMs ?? PACK_SMOKE_COMMAND_TIMEOUT_MS,
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`${options.label} failed: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    throw new Error(
      `${options.label} failed with code ${String(result.status)}${output ? `\n${output}` : ""}`,
    );
  }
  return result.stdout;
}

function packPackage(entry, destination, environment) {
  const output = runCommand(
    NPM_COMMAND,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json", "--loglevel=error"],
    { cwd: entry.directory, env: environment, label: `packing ${entry.manifest.name}` },
  );
  let records;
  try {
    records = JSON.parse(output);
  } catch (error) {
    throw new Error(`packing ${entry.manifest.name} returned invalid npm metadata`, {
      cause: error,
    });
  }
  const filename = records[0]?.filename;
  if (typeof filename !== "string")
    throw new Error(`packing ${entry.manifest.name} returned no tarball`);
  const tarball = join(destination, filename);
  if (!existsSync(tarball))
    throw new Error(`packing ${entry.manifest.name} did not create ${filename}`);
  return tarball;
}

function consumerProbeSource() {
  const imports = JSON.stringify(PUBLIC_PACKAGE_NAMES);
  const requiredImports = JSON.stringify(REQUIRED_PUBLIC_IMPORTS);
  return `
const packageNames = ${imports};
const requiredNames = new Set(${requiredImports});
const loadedNames = new Set();

for (const packageName of packageNames) {
  const module = await import(packageName);
  if (Object.keys(module).length === 0) throw new Error(\`empty public root: \${packageName}\`);
  loadedNames.add(packageName);
}

for (const packageName of requiredNames) {
  if (!loadedNames.has(packageName)) throw new Error(\`required public root was not loaded: \${packageName}\`);
}

for (const packageName of packageNames) {
  for (const privatePath of ["src/index.js", "dist/index.js", "private"]) {
    try {
      await import(packageName + "/" + privatePath);
    } catch (error) {
      if (error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") continue;
      throw new Error(\`private subpath probe failed for \${packageName}/\${privatePath}\`, { cause: error });
    }
    throw new Error(\`private subpath unexpectedly imported: \${packageName}/\${privatePath}\`);
  }
}

process.stdout.write(\`sytui-pack: \${packageNames.length} public roots and private subpaths verified\\n\`);
`;
}

function writeConsumer(directory, tarballs) {
  const dependencies = Object.fromEntries(
    PUBLIC_PACKAGE_NAMES.map((name) => {
      const tarball = tarballs.get(name);
      if (tarball === undefined) throw new Error(`missing packed tarball for ${name}`);
      return [name, `file:${tarball}`];
    }),
  );
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-packed-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(directory, "verify.mjs"), consumerProbeSource());
}

export function runPackSmoke() {
  const entries = packageEntries();
  const buildOrder = packageBuildOrder(PUBLIC_PACKAGE_NAMES, entries);
  const temporaryDirectory = createTemporaryDirectory();
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const packDirectory = join(temporaryDirectory, "packs");
  const consumerDirectory = join(temporaryDirectory, "consumer");
  const userConfigPath = join(temporaryDirectory, "npmrc");
  for (const directory of [cacheDirectory, packDirectory, consumerDirectory]) {
    mkdirSync(directory, { recursive: true });
  }
  writeFileSync(userConfigPath, "# isolated SyTUI pack smoke configuration\n");
  const environment = commandEnvironment(cacheDirectory, userConfigPath);
  const tarballs = new Map();

  try {
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      runCommand(NPM_COMMAND, ["run", "build", "--silent"], {
        cwd: entry.directory,
        env: environment,
        label: `building ${name}`,
      });
    }
    for (const name of PUBLIC_PACKAGE_NAMES) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      tarballs.set(name, packPackage(entry, packDirectory, environment));
    }
    writeConsumer(consumerDirectory, tarballs);
    runCommand(
      NPM_COMMAND,
      [
        "install",
        "--offline",
        "--ignore-scripts",
        "--omit=peer",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        "--loglevel=error",
      ],
      { cwd: consumerDirectory, env: environment, label: "installing packed consumer" },
    );
    const probeOutput = runCommand(process.execPath, ["verify.mjs"], {
      cwd: consumerDirectory,
      env: environment,
      label: "running packed consumer",
    }).trim();
    process.stdout.write(`${probeOutput}\n`);
    return Object.freeze({ packageNames: PUBLIC_PACKAGE_NAMES, buildOrder });
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runPackSmoke();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-pack: ${message}\n`);
    process.exitCode = 1;
  }
}
