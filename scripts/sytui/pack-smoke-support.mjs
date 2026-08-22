import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGES_ROOT = join(ROOT, "packages");
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const MAX_PEER_PACKAGES = 32;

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

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function assertPackedEntryMetadata(name, sourceManifest, packedManifest) {
  for (const field of [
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
  ]) {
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

  for (const adapterName of adapterNames) {
    const peers = entries.get(adapterName)?.manifest.peerDependencies ?? {};
    for (const peer of Object.keys(peers)) {
      const source = resolveInstalledPackageDirectory(ROOT, peer);
      copyPackage(
        source,
        join(consumerDirectory, "node_modules", ...peer.split("/")),
        consumerDirectory,
      );
    }
  }
}
