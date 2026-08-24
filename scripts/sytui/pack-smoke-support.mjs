import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGES_ROOT = join(ROOT, "packages");
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const PACKED_ARCHIVE_PATH_PATTERN =
  /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*[\\])(?!.*\/\/)package(?:\/|$)/u;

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
  const entries = output.split(/\r?\n/u).filter(Boolean);
  const headers = runCommand(TAR_COMMAND, ["-tvf", tarball], {
    cwd: ROOT,
    env: environment,
    label: `inspecting packed archive headers for ${name}`,
  })
    .split(/\r?\n/u)
    .filter(Boolean);
  if (entries.length !== headers.length) {
    throw new Error(
      `packed ${name} archive listing and header counts differ (${String(entries.length)} versus ${String(headers.length)})`,
    );
  }
  const archiveEntries = new Set();
  entries.forEach((entry, index) => {
    assertPackedArchivePath(name, entry);
    if (archiveEntries.has(entry)) {
      throw new Error(`packed ${name} archive contains duplicate entry ${entry}`);
    }
    assertPackedArchiveHeader(name, headers[index], entry);
    archiveEntries.add(entry);
  });
  return archiveEntries;
}

function assertPackedArchivePath(name, entry) {
  if (!PACKED_ARCHIVE_PATH_PATTERN.test(entry)) {
    throw new Error(`packed ${name} archive entry is outside package/: ${entry}`);
  }
}

function assertPackedArchiveHeader(name, header, entry) {
  const mode = header.split(/\s+/u, 1)[0];
  if (!/^[dlh-][rwxstST-]{9}\+?$/u.test(mode)) {
    throw new Error(`packed ${name} archive entry has an unsupported header for ${entry}`);
  }
  const linkKind = { h: "hard", l: "symbolic" }[mode[0]];
  if (linkKind !== undefined) {
    throw new Error(`packed ${name} archive entry is a ${linkKind} link: ${entry}`);
  }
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
