#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  ADAPTER_CONDITIONS,
  PUBLIC_PACKAGE_NAMES,
  assertPackageInventory,
  assertPackedExportTargets,
  assertPackedEntryMetadata,
  assertRuntimeDependencyGraph,
  copyPeerPackageTree,
  packageBuildOrder,
  packageEntries,
  packageRuntimeClosure,
  publicExportSubpaths,
  readPackedMetadata,
  readPackedArchiveEntries,
} from "./pack-smoke-support.mjs";

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const TYPESCRIPT_CLI = resolve(import.meta.dirname, "../../node_modules/typescript/bin/tsc");
export const PACK_SMOKE_COMMAND_TIMEOUT_MS = 120_000;

export {
  ADAPTER_PACKAGE_NAMES,
  CORE_PUBLIC_PACKAGE_NAMES,
  PUBLIC_PACKAGE_NAMES,
  REQUIRED_PUBLIC_IMPORTS,
  assertPackageInventory,
  assertPackedEntryMetadata,
  assertPackedExportTargets,
  assertRuntimeDependencyGraph,
  packageBuildOrder,
  packageRuntimeClosure,
  publicExportSubpaths,
  publicExportTargets,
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

function publicImportEntries(packageNames, entries) {
  return packageNames.flatMap((packageName) => {
    const entry = entries.get(packageName);
    if (entry === undefined) throw new Error(`missing package metadata for ${packageName}`);
    return publicExportSubpaths(entry.manifest.exports).map((subpath) => ({
      kind: subpath === "./package.json" ? "json" : "module",
      specifier: subpath === "." ? packageName : `${packageName}/${subpath.slice(2)}`,
    }));
  });
}

function consumerProbeSource(packageNames, requiredNames, fixtureName, publicImports) {
  const imports = JSON.stringify(packageNames);
  const requiredImports = JSON.stringify(requiredNames);
  const exportImports = JSON.stringify(publicImports);
  return `
const packageNames = ${imports};
const requiredNames = new Set(${requiredImports});
const publicImports = ${exportImports};
const loadedNames = new Set();

for (const packageName of packageNames) {
  const module = await import(packageName);
  if (Object.keys(module).length === 0) throw new Error(\`empty public root: \${packageName}\`);
  loadedNames.add(packageName);
}

for (const packageName of requiredNames) {
  if (!loadedNames.has(packageName)) throw new Error(\`required public root was not loaded: \${packageName}\`);
}

for (const { kind, specifier } of publicImports) {
  const resolved = await import.meta.resolve(specifier);
  if (kind === "module") {
    const module = await import(specifier);
    if (Object.keys(module).length === 0) throw new Error(\`empty public export: \${specifier}\`);
  }
  if (!resolved.includes("/node_modules/")) {
    throw new Error(\`workspace resolution for \${specifier}: \${resolved}\`);
  }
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

function typeConsumerSource(publicImports) {
  const moduleImports = publicImports.filter(({ kind }) => kind === "module");
  const imports = moduleImports.map(
    ({ specifier }, index) =>
      `import type * as PublicExport${String(index)} from ${JSON.stringify(specifier)};`,
  );
  const surfaces = moduleImports.map((_, index) => `typeof PublicExport${String(index)}`);
  return `${imports.join("\n")}\n\ntype PackedPublicSurface = [${surfaces.join(", ")}];\nexport type { PackedPublicSurface };\n`;
}

function typeConsumerConfig() {
  return `${JSON.stringify(
    {
      compilerOptions: {
        exactOptionalPropertyTypes: true,
        forceConsistentCasingInFileNames: true,
        lib: ["ES2024", "DOM", "DOM.Iterable"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noEmit: true,
        noImplicitOverride: true,
        noUncheckedIndexedAccess: true,
        strict: true,
        target: "ES2024",
        types: [],
      },
      include: ["verify.ts"],
    },
    null,
    2,
  )}\n`;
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
    consumerProbeSource(
      options.probeNames ?? packageNames,
      options.requiredImports ?? options.probeNames ?? packageNames,
      options.name,
      options.publicImports ?? [],
    ),
  );
  writeFileSync(join(directory, "verify.ts"), typeConsumerSource(options.publicImports ?? []));
  writeFileSync(join(directory, "tsconfig.json"), typeConsumerConfig());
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

function runConsumer(directory, environment, name, conditions = ["node", "import"]) {
  const conditionArguments = conditions.flatMap((condition) => ["--conditions", condition]);
  const probeOutput = runCommand(process.execPath, [...conditionArguments, "verify.mjs"], {
    cwd: directory,
    env: environment,
    label: `running ${name}`,
  }).trim();
  process.stdout.write(`${probeOutput}\n`);
}

function extractPackedPackage(
  name,
  parentNodeModules,
  tarballs,
  packedManifests,
  environment,
  active,
) {
  const packageDirectory = join(parentNodeModules, ...name.split("/"));
  if (existsSync(join(packageDirectory, "package.json"))) return;
  if (active.has(name)) throw new Error(`packed package dependency cycle at ${name}`);
  const tarball = tarballs.get(name);
  if (tarball === undefined) throw new Error(`missing packed tarball for ${name}`);
  const manifest = packedManifests.get(name);
  if (manifest === undefined) throw new Error(`missing packed metadata for ${name}`);
  active.add(name);
  mkdirSync(packageDirectory, { recursive: true });
  runCommand(TAR_COMMAND, ["-xf", tarball, "-C", packageDirectory, "--strip-components=1"], {
    cwd: packageDirectory,
    env: environment,
    label: `extracting ${name}`,
  });
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (!tarballs.has(dependency)) {
      throw new Error(`${name} packed dependency is not in the local pack set: ${dependency}`);
    }
    extractPackedPackage(
      dependency,
      join(packageDirectory, "node_modules"),
      tarballs,
      packedManifests,
      environment,
      active,
    );
  }
  active.delete(name);
}

function installIsolatedPackageTree(
  name,
  consumerDirectory,
  tarballs,
  packedManifests,
  environment,
) {
  const nodeModulesDirectory = join(consumerDirectory, "node_modules");
  rmSync(nodeModulesDirectory, { recursive: true, force: true });
  mkdirSync(nodeModulesDirectory, { recursive: true });
  extractPackedPackage(
    name,
    nodeModulesDirectory,
    tarballs,
    packedManifests,
    environment,
    new Set(),
  );
}

function runTypeConsumer(directory, environment, name) {
  if (!existsSync(TYPESCRIPT_CLI)) throw new Error(`missing TypeScript compiler for ${name}`);
  runCommand(
    process.execPath,
    [TYPESCRIPT_CLI, "--project", "tsconfig.json", "--pretty", "false"],
    { cwd: directory, env: environment, label: `typechecking ${name} consumer` },
  );
}

export function runPackSmoke() {
  const entries = packageEntries();
  assertPackageInventory(PUBLIC_PACKAGE_NAMES, entries);
  assertRuntimeDependencyGraph(PUBLIC_PACKAGE_NAMES, entries);
  const buildOrder = packageBuildOrder(PUBLIC_PACKAGE_NAMES, entries);
  const temporaryDirectory = createTemporaryDirectory();
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const packsDirectory = join(temporaryDirectory, "packs");
  const userConfigPath = join(temporaryDirectory, "npmrc");
  for (const directory of [cacheDirectory, packsDirectory]) {
    mkdirSync(directory, { recursive: true });
  }
  writeFileSync(userConfigPath, "# isolated SyTUI pack smoke configuration\n");
  const environment = commandEnvironment(cacheDirectory, userConfigPath);
  const tarballs = new Map();
  const packedManifests = new Map();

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
      assertPackedExportTargets(
        name,
        packedMetadata,
        readPackedArchiveEntries(tarball, name, environment, runCommand),
      );
      packedManifests.set(name, packedMetadata);
    }
    for (const name of PUBLIC_PACKAGE_NAMES) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      const consumerDirectory = join(
        temporaryDirectory,
        `${name.replaceAll("/", "-").replaceAll("@", "")}-consumer`,
      );
      mkdirSync(consumerDirectory, { recursive: true });
      const localClosure = packageRuntimeClosure(name, entries);
      writeConsumer(consumerDirectory, localClosure, tarballs, {
        name,
        peerDependencies: entry.manifest.peerDependencies ?? {},
        probeNames: [name],
        requiredImports: [name],
        publicImports: publicImportEntries([name], entries),
      });
      installConsumer(consumerDirectory, environment, `${name} consumer`);
      installIsolatedPackageTree(name, consumerDirectory, tarballs, packedManifests, environment);
      copyPeerPackageTree([name], entries, consumerDirectory);
      runConsumer(consumerDirectory, environment, `${name} consumer`, ADAPTER_CONDITIONS[name]);
      runTypeConsumer(consumerDirectory, environment, `${name} consumer`);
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
