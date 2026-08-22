#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  ADAPTER_CONDITIONS,
  ADAPTER_PACKAGE_NAMES,
  CORE_PUBLIC_PACKAGE_NAMES,
  PUBLIC_PACKAGE_NAMES,
  REQUIRED_PUBLIC_IMPORTS,
  assertPackageInventory,
  assertPackedEntryMetadata,
  assertRuntimeDependencyGraph,
  copyPeerPackageTree,
  packageBuildOrder,
  packageEntries,
  packageRuntimeClosure,
  readPackedMetadata,
} from "./pack-smoke-support.mjs";

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
export const PACK_SMOKE_COMMAND_TIMEOUT_MS = 120_000;

export {
  ADAPTER_PACKAGE_NAMES,
  CORE_PUBLIC_PACKAGE_NAMES,
  PUBLIC_PACKAGE_NAMES,
  REQUIRED_PUBLIC_IMPORTS,
  assertPackageInventory,
  assertRuntimeDependencyGraph,
  packageBuildOrder,
  packageRuntimeClosure,
} from "./pack-smoke-support.mjs";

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

function packDirectory(directory, name, destination, environment) {
  const output = runCommand(
    NPM_COMMAND,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json", "--loglevel=error"],
    { cwd: directory, env: environment, label: `packing ${name}` },
  );
  let records;
  try {
    records = JSON.parse(output);
  } catch (error) {
    throw new Error(`packing ${name} returned invalid npm metadata`, { cause: error });
  }
  const filename = records[0]?.filename;
  if (typeof filename !== "string") throw new Error(`packing ${name} returned no tarball`);
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) throw new Error(`packing ${name} did not create ${filename}`);
  return tarball;
}

function packPackage(entry, destination, environment) {
  return packDirectory(entry.directory, entry.manifest.name, destination, environment);
}

function consumerProbeSource(packageNames, requiredNames, fixtureName) {
  const imports = JSON.stringify(packageNames);
  const requiredImports = JSON.stringify(requiredNames);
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

process.stdout.write(\`sytui-pack: ${fixtureName}: \${packageNames.length} public roots and private subpaths verified\\n\`);
`;
}

function writeConsumer(directory, packageNames, tarballs, options) {
  const dependencies = Object.fromEntries(
    (options.dependencyNames ?? packageNames).map((name) => {
      const tarball = tarballs.get(name);
      if (tarball === undefined) throw new Error(`missing packed tarball for ${name}`);
      return [name, `file:${tarball}`];
    }),
  );
  const peerDependencies = options.peerDependencies ?? {};
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-packed-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
        ...(Object.keys(peerDependencies).length === 0 ? {} : { peerDependencies }),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(directory, "verify.mjs"),
    consumerProbeSource(packageNames, options.requiredImports ?? packageNames, options.name),
  );
}

function installConsumer(directory, environment, name) {
  runCommand(
    NPM_COMMAND,
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--omit=peer",
      "--legacy-peer-deps",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      "--loglevel=error",
    ],
    { cwd: directory, env: environment, label: `installing ${name}` },
  );
}

function runConsumer(directory, environment, name, conditions) {
  const conditionArguments = conditions.flatMap((condition) => ["--conditions", condition]);
  const probeOutput = runCommand(process.execPath, [...conditionArguments, "verify.mjs"], {
    cwd: directory,
    env: environment,
    label: `running ${name}`,
  }).trim();
  process.stdout.write(`${probeOutput}\n`);
}

export function runPackSmoke() {
  const entries = packageEntries();
  assertPackageInventory(PUBLIC_PACKAGE_NAMES, entries);
  assertRuntimeDependencyGraph(PUBLIC_PACKAGE_NAMES, entries);
  assertRuntimeDependencyGraph(CORE_PUBLIC_PACKAGE_NAMES, entries);
  const buildOrder = packageBuildOrder(PUBLIC_PACKAGE_NAMES, entries);
  const temporaryDirectory = createTemporaryDirectory();
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const packsDirectory = join(temporaryDirectory, "packs");
  const coreConsumerDirectory = join(temporaryDirectory, "core-consumer");
  const userConfigPath = join(temporaryDirectory, "npmrc");
  for (const directory of [cacheDirectory, packsDirectory, coreConsumerDirectory]) {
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
      const tarball = packPackage(entry, packsDirectory, environment);
      tarballs.set(name, tarball);
      const packedMetadata = readPackedMetadata(tarball, name, environment, runCommand);
      assertPackedEntryMetadata(name, entry.manifest, packedMetadata);
    }
    writeConsumer(coreConsumerDirectory, CORE_PUBLIC_PACKAGE_NAMES, tarballs, {
      name: "core",
      requiredImports: REQUIRED_PUBLIC_IMPORTS,
    });
    installConsumer(coreConsumerDirectory, environment, "core consumer");
    runConsumer(coreConsumerDirectory, environment, "core consumer", ["node", "import"]);

    for (const name of ADAPTER_PACKAGE_NAMES) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      const consumerDirectory = join(
        temporaryDirectory,
        `${name.replaceAll("/", "-").replaceAll("@", "")}-consumer`,
      );
      mkdirSync(consumerDirectory, { recursive: true });
      const localClosure = packageRuntimeClosure(name, entries);
      const peerDependencies = entry.manifest.peerDependencies ?? {};
      writeConsumer(consumerDirectory, localClosure, tarballs, {
        name,
        requiredImports: [name],
        peerDependencies,
      });
      installConsumer(consumerDirectory, environment, `${name} adapter consumer`);
      copyPeerPackageTree([name], entries, consumerDirectory);
      runConsumer(
        consumerDirectory,
        environment,
        `${name} adapter consumer`,
        ADAPTER_CONDITIONS[name],
      );
    }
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
