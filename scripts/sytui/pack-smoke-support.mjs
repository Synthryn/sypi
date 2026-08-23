import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGES_ROOT = join(ROOT, "packages");
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const MAX_PEER_PACKAGES = 32;
const REGISTRY_START_TIMEOUT_MS = 5_000;

const PACKED_MANIFEST_FIELDS = Object.freeze([
  "name",
  "version",
  "private",
  "license",
  "type",
  "main",
  "types",
  "files",
  "exports",
  "dependencies",
  "peerDependencies",
  "engines",
]);

export const PUBLIC_PACKAGE_NAMES = Object.freeze([
  "@sytui/spec",
  "@sytui/core",
  "@sytui/controllers",
  "@sytui/jsx",
  "@sytui/primitives",
  "@sytui/host-node",
  "@sytui/ui",
  "@sytui/extension-sdk",
  "@sytui/extension-host",
  "@sytui/testing",
  "sytui",
  "@sytui/react",
  "@sytui/solid",
  "@sytui/vue",
]);

export const CORE_PUBLIC_PACKAGE_NAMES = Object.freeze([
  "@sytui/spec",
  "@sytui/core",
  "@sytui/controllers",
  "@sytui/extension-sdk",
  "@sytui/extension-host",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/primitives",
  "@sytui/testing",
  "@sytui/ui",
  "sytui",
]);

export const ADAPTER_PACKAGE_NAMES = Object.freeze(["@sytui/react", "@sytui/solid", "@sytui/vue"]);

export const REQUIRED_PUBLIC_IMPORTS = Object.freeze([
  "@sytui/spec",
  "@sytui/core",
  "@sytui/ui",
  "sytui",
]);

export const ADAPTER_CONDITIONS = Object.freeze({
  "@sytui/react": Object.freeze(["node", "import"]),
  "@sytui/solid": Object.freeze(["node", "import"]),
  "@sytui/vue": Object.freeze(["node", "import"]),
});

export function packageEntries() {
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

export function assertPackageInventory(
  packageNames = PUBLIC_PACKAGE_NAMES,
  entries = packageEntries(),
) {
  const expected = new Set(packageNames);
  if (expected.size !== packageNames.length) {
    throw new Error("SyTUI pack smoke has duplicate public package names");
  }
  if (entries.size !== expected.size) {
    throw new Error(
      `SyTUI pack smoke expected ${String(expected.size)} extraction manifests, found ${String(entries.size)}`,
    );
  }
  for (const name of expected) {
    if (!entries.has(name)) throw new Error(`missing extraction package manifest for ${name}`);
  }
  for (const name of entries.keys()) {
    if (!expected.has(name)) throw new Error(`unlisted extraction package manifest for ${name}`);
  }
}

export function assertRuntimeDependencyGraph(
  packageNames = PUBLIC_PACKAGE_NAMES,
  entries = packageEntries(),
) {
  const packageSet = new Set(packageNames);
  for (const name of packageNames) {
    const entry = entries.get(name);
    if (entry === undefined) throw new Error(`missing local SyTUI package ${name}`);
    for (const dependency of Object.keys(entry.manifest.dependencies ?? {})) {
      if (!entries.has(dependency)) {
        throw new Error(`${name} declares a dependency without a local manifest: ${dependency}`);
      }
      if (!packageSet.has(dependency)) {
        throw new Error(`${name} declares a dependency outside the pack set: ${dependency}`);
      }
    }
  }
}

export function packageRuntimeClosure(name, entries = packageEntries()) {
  const visited = new Set();
  const visiting = new Set();
  const closure = [];

  function visit(packageName) {
    if (visited.has(packageName)) return;
    const entry = entries.get(packageName);
    if (entry === undefined) throw new Error(`missing local SyTUI package ${packageName}`);
    if (visiting.has(packageName)) {
      throw new Error(`SyTUI package dependency cycle at ${packageName}`);
    }
    visiting.add(packageName);
    for (const dependency of Object.keys(entry.manifest.dependencies ?? {})) visit(dependency);
    visiting.delete(packageName);
    visited.add(packageName);
    closure.push(packageName);
  }

  visit(name);
  return closure;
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

export function readPackedMetadata(tarball, name, environment, runCommand) {
  const output = runCommand(TAR_COMMAND, ["-xOf", tarball, "package/package.json"], {
    cwd: ROOT,
    env: environment,
    label: `reading packed metadata for ${name}`,
  });
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`packed ${name} metadata is not valid JSON`, { cause: error });
  }
}

export function readPackedArchiveEntries(tarball, name, environment, runCommand) {
  const output = runCommand(TAR_COMMAND, ["-tf", tarball], {
    cwd: ROOT,
    env: environment,
    label: `listing packed archive for ${name}`,
  });
  return new Set(output.split(/\r?\n/u).filter(Boolean));
}

export function tarballDigests(tarball) {
  const bytes = readFileSync(tarball);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sha512Bytes = createHash("sha512").update(bytes).digest();
  return Object.freeze({
    sha256,
    sha1: createHash("sha1").update(bytes).digest("hex"),
    sha512: sha512Bytes.toString("base64"),
    integrity: `sha512-${sha512Bytes.toString("base64")}`,
  });
}

export function assertTarballDigests(name, tarball, expected) {
  const actual = tarballDigests(tarball);
  for (const field of ["sha256", "sha1", "sha512", "integrity"]) {
    if (actual[field] !== expected[field]) {
      throw new Error(`packed ${name} tarball ${field} digest changed`);
    }
  }
  return actual;
}

function packageManifest(directory) {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

export function externalPackageDirectories(packageNames, entries = packageEntries()) {
  const directories = new Map();
  const visited = new Set();
  const queue = packageNames.map((name) => ({ name, optional: false, fromDirectory: ROOT }));

  while (queue.length > 0) {
    const item = queue.pop();
    if (item === undefined || visited.has(item.name)) continue;
    const name = item.name;
    visited.add(name);
    const local = entries.get(name);
    let directory;
    try {
      directory = local?.directory ?? resolveInstalledPackageDirectory(item.fromDirectory, name);
    } catch (error) {
      if (item.optional) continue;
      throw error;
    }
    const manifest = local?.manifest ?? packageManifest(directory);
    if (local === undefined) directories.set(name, directory);
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!entries.has(dependency))
          queue.push({
            name: dependency,
            optional: field === "optionalDependencies",
            fromDirectory: directory,
          });
      }
    }
  }
  return directories;
}

const REGISTRY_SERVER_SOURCE = String.raw`import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [configPath, readyPath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const byName = new Map(config.entries.map((entry) => [entry.name, entry]));
const byToken = new Map(config.entries.map((entry) => [entry.token, entry]));
const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
  const packageName = pathname.startsWith("/registry/") ? pathname.slice("/registry/".length) : undefined;
  const tarballToken = pathname.startsWith("/tarballs/") ? pathname.slice("/tarballs/".length).replace(/\.tgz$/u, "") : undefined;
  if (request.method !== "GET") {
    response.writeHead(405).end();
    return;
  }
  if (packageName !== undefined) {
    const entry = byName.get(packageName);
    if (entry === undefined) {
      response.writeHead(404).end();
      return;
    }
    const version = {
      ...entry.manifest,
      dist: {
        tarball: "http://127.0.0.1:" + String(server.address().port) + "/tarballs/" + entry.token + ".tgz",
        shasum: entry.digests.sha1,
        integrity: entry.digests.integrity,
      },
    };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      name: entry.name,
      "dist-tags": { latest: entry.version },
      versions: { [entry.version]: version },
    }));
    return;
  }
  if (tarballToken !== undefined) {
    const entry = byToken.get(tarballToken);
    if (entry === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(entry.tarball));
    return;
  }
  response.writeHead(404).end();
});
server.listen(0, "127.0.0.1", () => {
  writeFileSync(readyPath, JSON.stringify({ port: server.address().port }));
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;

export function startLocalRegistry(directory, tarballs, entries = packageEntries()) {
  const external = externalPackageDirectories([...tarballs.keys(), "@types/react"], entries);
  const allTarballs = new Map(tarballs);
  const allEntries = new Map(entries);
  for (const [name, packageDirectory] of external) {
    allEntries.set(name, {
      directory: packageDirectory,
      manifest: packageManifest(packageDirectory),
    });
  }
  const registryDirectory = mkdtempSync(join(directory, "registry-"));
  const registryTarballs = join(registryDirectory, "tarballs");
  mkdirSync(registryTarballs, { recursive: true });
  const registryEntries = [];
  let index = 0;
  for (const [name, tarball] of allTarballs) {
    const manifest = allEntries.get(name)?.manifest;
    if (manifest === undefined) throw new Error(`missing registry manifest for ${name}`);
    const token = `package-${String(index)}`;
    index += 1;
    const destination = join(registryTarballs, `${token}.tgz`);
    writeFileSync(destination, readFileSync(tarball));
    assertTarballDigests(name, destination, tarballDigests(tarball));
    registryEntries.push({
      name,
      version: manifest.version,
      manifest,
      token,
      tarball: destination,
      digests: tarballDigests(destination),
    });
  }
  const externalPacks = new Map();
  for (const [name, packageDirectory] of external) {
    if (allTarballs.has(name)) continue;
    externalPacks.set(name, packageDirectory);
  }
  return {
    directory: registryDirectory,
    entries: registryEntries,
    externalPacks,
  };
}

export function addPackedExternalPackage(registry, name, tarball, manifest) {
  if (registry.entries.some((entry) => entry.name === name)) return;
  const token = `package-${String(registry.entries.length)}`;
  const destination = join(registry.directory, "tarballs", `${token}.tgz`);
  writeFileSync(destination, readFileSync(tarball));
  assertTarballDigests(name, destination, tarballDigests(tarball));
  registry.entries.push({
    name,
    version: manifest.version,
    manifest,
    token,
    tarball: destination,
    digests: tarballDigests(destination),
  });
}

export function launchLocalRegistry(registry) {
  const configPath = join(registry.directory, "config.json");
  const readyPath = join(registry.directory, "ready.json");
  writeFileSync(configPath, JSON.stringify({ entries: registry.entries }));
  const serverPath = join(registry.directory, "server.mjs");
  writeFileSync(serverPath, REGISTRY_SERVER_SOURCE);
  const child = spawn(process.execPath, [serverPath, configPath, readyPath], {
    cwd: ROOT,
    stdio: "ignore",
    windowsHide: true,
  });
  const started = Date.now();
  while (!existsSync(readyPath)) {
    if (child.exitCode !== null) throw new Error("local SyTUI registry exited before startup");
    if (Date.now() - started > REGISTRY_START_TIMEOUT_MS) {
      child.kill();
      throw new Error("local SyTUI registry did not start");
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  const { port } = JSON.parse(readFileSync(readyPath, "utf8"));
  if (!Number.isInteger(port) || port <= 0) {
    child.kill();
    throw new Error("local SyTUI registry reported an invalid port");
  }
  return Object.freeze({
    url: `http://127.0.0.1:${String(port)}/registry/`,
    stop() {
      child.kill();
    },
  });
}

export function assertInstalledRuntimeGraph(
  consumerDirectory,
  targetName,
  expectedNames,
  packedManifests,
) {
  const consumerModules = resolve(join(consumerDirectory, "node_modules"));
  const expected = new Set(expectedNames);
  const installed = new Map();
  for (const name of expected) {
    const directory = resolveInstalledPackageDirectory(consumerDirectory, name);
    if (!resolve(directory).startsWith(`${consumerModules}${sep}`)) {
      throw new Error(`${targetName} resolved ${name} outside its clean consumer`);
    }
    if (installed.has(name)) throw new Error(`${targetName} installed duplicate ${name}`);
    installed.set(name, directory);
    const packedManifest = packedManifests.get(name);
    if (packedManifest === undefined) throw new Error(`missing packed metadata for ${name}`);
    const installedManifest = packageManifest(directory);
    for (const field of ["name", "version", "dependencies", "peerDependencies"]) {
      if (!sameJson(installedManifest[field], packedManifest[field])) {
        throw new Error(`${targetName} installed ${name} changed its ${field} metadata`);
      }
    }
  }
  if (installed.size !== expected.size) {
    throw new Error(
      `${targetName} installed ${String(installed.size)} of ${String(expected.size)} local packages`,
    );
  }
  if (!installed.has(targetName)) throw new Error(`${targetName} clean consumer omitted its root`);
  for (const [name, directory] of installed) {
    const manifest = packageManifest(directory);
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      if (!expected.has(dependency)) continue;
      const resolved = resolveInstalledPackageDirectory(directory, dependency);
      if (resolve(resolved) !== resolve(installed.get(dependency))) {
        throw new Error(`${name} installed dependency edge does not resolve to ${dependency}`);
      }
    }
  }
  return installed;
}

function collectExportTargets(value, subpath, targets) {
  if (typeof value === "string") {
    targets.push(Object.freeze({ subpath, target: value }));
    return;
  }
  if (Array.isArray(value)) {
    for (const candidate of value) collectExportTargets(candidate, subpath, targets);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const candidate of Object.values(value)) collectExportTargets(candidate, subpath, targets);
}

export function publicExportSubpaths(exportsField) {
  if (typeof exportsField === "string" || Array.isArray(exportsField)) return ["."];
  if (exportsField === null || typeof exportsField !== "object") return [];
  const keys = Object.keys(exportsField);
  if (!keys.some((key) => key === "." || key.startsWith("./"))) return ["."];
  return keys.filter((key) => key === "." || key.startsWith("./")).toSorted();
}

export function publicExportTargets(exportsField) {
  const targets = [];
  for (const subpath of publicExportSubpaths(exportsField)) {
    if (typeof exportsField === "string" || Array.isArray(exportsField)) {
      collectExportTargets(exportsField, subpath, targets);
      continue;
    }
    if (exportsField === null || typeof exportsField !== "object") continue;
    const value =
      publicExportSubpaths(exportsField).length === 1 && !("." in exportsField)
        ? exportsField
        : exportsField[subpath];
    collectExportTargets(value, subpath, targets);
  }
  return targets;
}

function archiveTargetMatches(target, archiveEntries) {
  if (!target.startsWith("./")) return [];
  const relativeTarget = target.slice(2);
  if (!relativeTarget.includes("*")) {
    const archivePath = `package/${relativeTarget}`;
    return archiveEntries.has(archivePath) ? [archivePath] : [];
  }
  const pattern = new RegExp(
    `^package/${relativeTarget.split("*").map(escapeRegExp).join("(.+)")}$`,
  );
  return [...archiveEntries].filter((entry) => pattern.test(entry));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function assertPackedExportTargets(name, packedManifest, archiveEntries) {
  const targets = publicExportTargets(packedManifest.exports);
  const subpaths = publicExportSubpaths(packedManifest.exports);
  if (targets.length === 0 && subpaths.length > 0) {
    throw new Error(`packed ${name} exports no target for ${subpaths.join(", ")}`);
  }
  for (const subpath of subpaths) {
    if (!targets.some((entry) => entry.subpath === subpath)) {
      throw new Error(`packed ${name} exports no target for ${subpath}`);
    }
  }
  for (const { subpath, target } of targets) {
    const matches = archiveTargetMatches(target, archiveEntries);
    if (matches.length === 0) {
      throw new Error(`packed ${name} export ${subpath} points to missing ${target}`);
    }
  }
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function assertPackedEntryMetadata(name, sourceManifest, packedManifest) {
  for (const field of PACKED_MANIFEST_FIELDS) {
    if (!sameJson(packedManifest[field], sourceManifest[field])) {
      throw new Error(`packed ${name} metadata changed its public ${field} entry`);
    }
  }
  const rootExports = packedManifest.exports?.["."];
  if (
    rootExports === null ||
    typeof rootExports !== "object" ||
    typeof rootExports.import !== "string" ||
    typeof rootExports.types !== "string"
  ) {
    throw new Error(`packed ${name} metadata has no import/types root entry`);
  }
  if (rootExports.import !== "./dist/index.js" || rootExports.types !== "./dist/index.d.ts") {
    throw new Error(`packed ${name} metadata points its root entry outside dist`);
  }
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
  throw new Error(`missing local peer package ${name}`);
}

export function copyPeerPackageTree(adapterNames, entries, consumerDirectory) {
  const copied = new Set();
  let packageCount = 0;

  function copyPackage(sourceDirectory, targetDirectory, targetRoot) {
    const key = `${sourceDirectory}:${targetDirectory}`;
    if (copied.has(key)) return;
    copied.add(key);
    packageCount += 1;
    if (packageCount > MAX_PEER_PACKAGES) {
      throw new Error(
        `adapter peer closure has more than ${String(MAX_PEER_PACKAGES)} local packages`,
      );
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

  const peerNames = new Set();
  for (const adapterName of adapterNames) {
    const peers = entries.get(adapterName)?.manifest.peerDependencies ?? {};
    for (const peer of Object.keys(peers)) peerNames.add(peer);
  }
  if (adapterNames.includes("@sytui/react")) peerNames.add("@types/react");
  for (const peer of peerNames) {
    const source = resolveInstalledPackageDirectory(ROOT, peer);
    copyPackage(
      source,
      join(consumerDirectory, "node_modules", ...peer.split("/")),
      consumerDirectory,
    );
  }
}
