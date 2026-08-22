#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPackedExportTargets,
  publicExportSubpaths,
} from "../../../scripts/sytui/pack-smoke-support.mjs";

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGES_ROOT, "..");
const TYPESCRIPT_CLI = resolve(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const MAX_PEER_PACKAGES = 32;
const LEGAL_ASSETS = Object.freeze([
  Object.freeze({
    path: "LICENSE",
    canonicalPath: join(REPOSITORY_ROOT, "LICENSE"),
  }),
  Object.freeze({
    path: "THIRD-PARTY-NOTICES",
    canonicalPath: join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES"),
  }),
]);
const DOCUMENTATION_ASSETS = Object.freeze(["docs/api.md", "docs/quickstart.md", "STABILITY.md"]);

function readManifest(directory) {
  const path = join(directory, "package.json");
  if (!existsSync(path)) {
    throw new Error(`missing package manifest: ${relative(REPOSITORY_ROOT, path)}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`invalid package manifest: ${relative(REPOSITORY_ROOT, path)}`, {
      cause: error,
    });
  }
  if (typeof manifest.name !== "string") {
    throw new Error(`package manifest has no name: ${relative(REPOSITORY_ROOT, path)}`);
  }
  return Object.freeze({ directory, manifest });
}

function packageEntries() {
  return new Map(
    readdirSync(PACKAGES_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^sytui(?:-|$)/u.test(entry.name))
      .map((entry) => {
        const packageEntry = readManifest(join(PACKAGES_ROOT, entry.name));
        return [packageEntry.manifest.name, packageEntry];
      }),
  );
}

function packageClosure(target, entries) {
  const order = [];
  const visited = new Set();
  const visiting = new Set();

  function visit(name) {
    if (visited.has(name)) return;
    const entry = entries.get(name);
    if (entry === undefined) {
      throw new Error(`${target.manifest.name} has no local package: ${name}`);
    }
    if (visiting.has(name)) throw new Error(`cyclic local package dependency at ${name}`);
    visiting.add(name);
    for (const dependency of Object.keys(entry.manifest.dependencies ?? {})) {
      if (entries.has(dependency)) visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  visit(target.manifest.name);
  return order;
}

function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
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

function buildPackage(entry, environment) {
  runCommand(NPM_COMMAND, ["run", "build", "--silent"], {
    cwd: entry.directory,
    env: environment,
    label: `building ${entry.manifest.name}`,
  });
}

function packedMetadata(tarball, name, environment) {
  const output = runCommand(TAR_COMMAND, ["-xOf", tarball, "package/package.json"], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `reading packed metadata for ${name}`,
  });
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`packed ${name} metadata is not valid JSON`, { cause: error });
  }
}

function assertLegalAssets(entry) {
  const declaredFiles = entry.manifest.files;
  if (!Array.isArray(declaredFiles)) {
    throw new Error(`${entry.manifest.name} must declare a files allowlist`);
  }
  for (const asset of LEGAL_ASSETS) {
    if (!declaredFiles.includes(asset.path)) {
      throw new Error(`${entry.manifest.name} files allowlist omits ${asset.path}`);
    }
    const packagePath = join(entry.directory, asset.path);
    if (!existsSync(packagePath)) {
      throw new Error(`${entry.manifest.name} is missing ${asset.path}`);
    }
    const packageBytes = readFileSync(packagePath);
    const canonicalBytes = readFileSync(asset.canonicalPath);
    if (!packageBytes.equals(canonicalBytes)) {
      throw new Error(`${entry.manifest.name} ${asset.path} differs from canonical attribution`);
    }
  }
}

function assertPackedArchive(name, sourceManifest, tarball, environment) {
  const archive = runCommand(TAR_COMMAND, ["-tf", tarball], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `listing packed ${name}`,
  });
  const files = new Set(archive.split(/\r?\n/u).filter(Boolean));
  for (const required of [
    "package/package.json",
    "package/README.md",
    "package/dist/index.js",
    "package/dist/index.d.ts",
    ...LEGAL_ASSETS.map((asset) => `package/${asset.path}`),
  ]) {
    if (!files.has(required)) throw new Error(`packed ${name} is missing ${required}`);
  }
  if (DOCUMENTATION_ASSETS.some((documentation) => sourceManifest.files.includes(documentation))) {
    for (const documentation of DOCUMENTATION_ASSETS) {
      if (!files.has(`package/${documentation}`)) {
        throw new Error(`packed ${name} is missing documentation ${documentation}`);
      }
    }
  }
  if ([...files].some((file) => /(?:^|\/)src(?:\/|$)/u.test(file))) {
    throw new Error(`packed ${name} includes source files`);
  }
  const manifest = packedMetadata(tarball, name, environment);
  for (const field of [
    "name",
    "version",
    "private",
    "license",
    "type",
    "main",
    "types",
    "exports",
    "dependencies",
    "peerDependencies",
    "files",
    "engines",
  ]) {
    if (JSON.stringify(manifest[field]) !== JSON.stringify(sourceManifest[field])) {
      throw new Error(`packed ${name} changed its ${field} metadata`);
    }
  }
  assertPackedExportTargets(name, manifest, files);
  for (const asset of LEGAL_ASSETS) {
    const packed = runCommand(TAR_COMMAND, ["-xOf", tarball, `package/${asset.path}`], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      label: `reading packed ${asset.path} for ${name}`,
    });
    const canonical = readFileSync(asset.canonicalPath, "utf8");
    if (packed !== canonical) {
      throw new Error(`packed ${name} ${asset.path} differs from canonical attribution`);
    }
  }
}

function packPackage(entry, destination, environment) {
  assertLegalAssets(entry);
  let records;
  try {
    records = JSON.parse(
      runCommand(
        NPM_COMMAND,
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          destination,
          "--json",
          "--loglevel=error",
        ],
        { cwd: entry.directory, env: environment, label: `packing ${entry.manifest.name}` },
      ),
    );
  } catch (error) {
    throw new Error(`packing ${entry.manifest.name} returned invalid npm metadata`, {
      cause: error,
    });
  }
  const filename = records[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error(`packing ${entry.manifest.name} returned no tarball`);
  }
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) {
    throw new Error(`packing ${entry.manifest.name} did not create ${filename}`);
  }
  assertPackedArchive(entry.manifest.name, entry.manifest, tarball, environment);
  return tarball;
}

function publicImportEntries(name, manifest) {
  return publicExportSubpaths(manifest.exports).map((subpath) => ({
    kind: subpath === "./package.json" ? "json" : "module",
    specifier: subpath === "." ? name : `${name}/${subpath.slice(2)}`,
  }));
}

function writeConsumer(directory, packageNames, tarballs, target) {
  const dependencies = Object.fromEntries(
    packageNames.map((name) => {
      const tarball = tarballs.get(name);
      if (tarball === undefined) throw new Error(`missing packed tarball for ${name}`);
      return [name, `file:${tarball}`];
    }),
  );
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-clean-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
        ...(Object.keys(target.manifest.peerDependencies ?? {}).length === 0
          ? {}
          : { peerDependencies: target.manifest.peerDependencies }),
      },
      null,
      2,
    )}\n`,
  );
  const names = JSON.stringify([target.manifest.name]);
  const publicImports = JSON.stringify(publicImportEntries(target.manifest.name, target.manifest));
  const customThemeCheck =
    target.manifest.name === "sytui"
      ? `
const facade = await import(packageNames[0]);
const theme = facade.defineTheme({
  id: "packed-facade-theme",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: facade.glyph("◆", "+") },
});
const provider = facade.createThemeProvider(theme);
assert.equal(Object.isFrozen(theme), true);
assert.equal(provider.token("accent"), "accent");
assert.equal(provider.glyph("marker"), "marker");
const compiled = provider.compile({
  style: { paint: { foreground: provider.token("accent") } },
});
assert.equal(compiled.ok, true);
assert.equal(compiled.value.style.paint.foreground, "cyan");
const resolvedTheme = provider.resolve({ ascii: true });
assert.equal(resolvedTheme.ok, true);
assert.equal(resolvedTheme.value.glyphs.marker.ascii, "+");
`
      : "";
  writeFileSync(
    join(directory, "verify.mjs"),
    `import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const packageNames = ${names};
const consumerRoot = realpathSync(dirname(fileURLToPath(import.meta.url)));
const nodeModulesRoot = realpathSync(join(consumerRoot, "node_modules"));
const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
const publicImports = ${publicImports};
for (const packageName of packageNames) {
  const module = await import(packageName);
  assert.ok(Object.keys(module).length > 0, \`empty public root: \${packageName}\`);
  const resolved = await import.meta.resolve(packageName);
  assert.ok(resolved.startsWith(nodeModulesUrl), \`workspace resolution for \${packageName}: \${resolved}\`);
  const physicalPath = realpathSync(fileURLToPath(resolved));
  assert.ok(
    physicalPath.startsWith(nodeModulesRoot + sep),
    \`workspace resolution for \${packageName}: \${physicalPath}\`,
  );
  for (const privatePath of ["src/index.js", "dist/index.js", "private"]) {
    await assert.rejects(
      import(packageName + "/" + privatePath),
      (error) => error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED",
    );
  }
}
for (const { kind, specifier } of publicImports) {
  const resolved = await import.meta.resolve(specifier);
  if (kind === "module") {
    const module = await import(specifier);
    assert.ok(Object.keys(module).length > 0, \`empty public export: \${specifier}\`);
  }
  assert.ok(resolved.includes("/node_modules/"), \`workspace resolution for \${specifier}: \${resolved}\`);
}
${customThemeCheck}
process.stdout.write(\`sytui-pack: \${packageNames.length} clean consumer roots verified\\n\`);
`,
  );
  const moduleImports = publicImportEntries(target.manifest.name, target.manifest).filter(
    ({ kind }) => kind === "module",
  );
  const typeImports = moduleImports.map(
    ({ specifier }, index) =>
      `import type * as PublicExport${String(index)} from ${JSON.stringify(specifier)};`,
  );
  const typeSurface = moduleImports.map((_, index) => `typeof PublicExport${String(index)}`);
  writeFileSync(
    join(directory, "verify.ts"),
    `${typeImports.join("\n")}\n\ntype PackedPublicSurface = [${typeSurface.join(", ")}];\nexport type { PackedPublicSurface };\n`,
  );
  writeFileSync(
    join(directory, "tsconfig.json"),
    `${JSON.stringify(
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
    )}\n`,
  );
}

function resolveInstalledPackageDirectory(fromDirectory, name) {
  const segments = name.split("/");
  let current = fromDirectory;
  while (true) {
    const directory = join(current, "node_modules", ...segments);
    if (existsSync(join(directory, "package.json"))) return directory;
    const parent = resolve(current, "..");
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`missing installed peer package ${name}`);
}

function copyPeerPackageTree(entry, consumerDirectory) {
  const copied = new Set();
  let packageCount = 0;

  function copyPackage(sourceDirectory, targetDirectory, targetRoot) {
    const key = `${sourceDirectory}:${targetDirectory}`;
    if (copied.has(key)) return;
    copied.add(key);
    packageCount += 1;
    if (packageCount > MAX_PEER_PACKAGES) {
      throw new Error(`adapter peer closure has more than ${String(MAX_PEER_PACKAGES)} packages`);
    }
    mkdirSync(targetDirectory, { recursive: true });
    cpSync(sourceDirectory, targetDirectory, { recursive: true, dereference: true });
    const manifest = JSON.parse(readFileSync(join(sourceDirectory, "package.json"), "utf8"));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      const sourceDependency = resolveInstalledPackageDirectory(sourceDirectory, dependency);
      const nestedDependency = join(sourceDirectory, "node_modules", ...dependency.split("/"));
      const targetDependency =
        resolve(nestedDependency) === resolve(sourceDependency)
          ? join(targetDirectory, "node_modules", ...dependency.split("/"))
          : join(targetRoot, "node_modules", ...dependency.split("/"));
      copyPackage(sourceDependency, targetDependency, targetRoot);
    }
  }

  const peerNames = new Set(Object.keys(entry.manifest.peerDependencies ?? {}));
  if (entry.manifest.name === "@sytui/react") peerNames.add("@types/react");
  for (const peer of peerNames) {
    copyPackage(
      resolveInstalledPackageDirectory(REPOSITORY_ROOT, peer),
      join(consumerDirectory, "node_modules", ...peer.split("/")),
      consumerDirectory,
    );
  }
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

function resolveTargetDirectory(packageDirectory) {
  const requested = packageDirectory ?? process.env.npm_package_json ?? process.cwd();
  const resolved = resolve(requested);
  return basename(resolved) === "package.json" ? dirname(resolved) : resolved;
}

export function runPackCheck(packageDirectory) {
  const targetDirectory = resolveTargetDirectory(packageDirectory);
  const entries = packageEntries();
  const target = [...entries.values()].find(
    (entry) => resolve(entry.directory) === targetDirectory,
  );
  if (target === undefined) throw new Error(`not an R1 SyTUI package: ${targetDirectory}`);
  const buildOrder = packageClosure(target, entries);
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-"));
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const packsDirectory = join(temporaryDirectory, "packs");
  const consumerDirectory = join(temporaryDirectory, "consumer");
  mkdirSync(cacheDirectory, { recursive: true });
  mkdirSync(packsDirectory, { recursive: true });
  mkdirSync(consumerDirectory, { recursive: true });
  const environment = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
  };
  const tarballs = new Map();
  const packedManifests = new Map();
  try {
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      buildPackage(entry, environment);
    }
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      const tarball = packPackage(entry, packsDirectory, environment);
      tarballs.set(name, tarball);
      packedManifests.set(name, packedMetadata(tarball, name, environment));
    }
    writeConsumer(consumerDirectory, buildOrder, tarballs, target);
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
      {
        cwd: consumerDirectory,
        env: environment,
        label: `installing ${target.manifest.name} consumer`,
      },
    );
    installIsolatedPackageTree(
      target.manifest.name,
      consumerDirectory,
      tarballs,
      packedManifests,
      environment,
    );
    copyPeerPackageTree(target, consumerDirectory);
    const output = runCommand(process.execPath, ["verify.mjs"], {
      cwd: consumerDirectory,
      env: environment,
      label: `running ${target.manifest.name} consumer`,
    });
    process.stdout.write(output);
    runTypeConsumer(consumerDirectory, environment, target.manifest.name);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runPackCheck(process.argv[2]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-pack: ${message}\n`);
    process.exitCode = 1;
  }
}
