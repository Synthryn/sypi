/**
 * sypi-ext/catalog — the extension index and the install list it writes to.
 *
 * Two install paths, both first class: a name resolved through the index we
 * publish, and a source spec typed straight through. The index schema, the
 * v1→v2 migration, the search hook, and the layered read are the product
 * catalog's (`readCatalog`, `migrateIndex`, `searchIndex`, `readCatalogFile`);
 * this module owns the install list in the product settings file, the seed
 * write, the profile gate recording, and the manifest refusals.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import * as ExtensionApi from "@synthryn/sypi-coding-agent/extension-api";

const {
  EXTENSION_API_VERSION,
  gateAllows,
  getAgentDir,
  isValidExtensionApiRange,
  migrateIndex,
  parseSypiPackageManifest,
  readCatalog: readProductCatalog,
  readProfileDocument,
  readSeedCatalog: readProductSeedCatalog,
  resolveActiveProfileName,
  satisfiesExtensionApi,
  searchIndex,
  setGateEntry,
  settingsPath,
  stateDir,
} = ExtensionApi;
type ExtensionIndex = ExtensionApi.ExtensionIndex;
type ExtensionRequirement = ExtensionApi.ExtensionRequirement;
type IndexEntry = ExtensionApi.IndexEntry;
type SypiExtensionManifest = ExtensionApi.SypiExtensionManifest;

/** Source specs the package layer accepts verbatim; anything else is a path. */
const SOURCE_SCHEME = /^(?:npm:|git:|https?:\/\/|ssh:\/\/|git:\/\/)/u;
const INDEX_FILE = "index.json";
const DOMAIN = "ext";
const UNSHIPPED_NAMES = new Set(["mysql", "sypi-mysql"]);
const UNSHIPPED_PACKAGES = new Set(["sypi-mysql"]);
const BUILT_IN_NAMES = new Set(["ext", "google-oauth", "stdin"]);
const BUILT_IN_PACKAGES = new Set([
  "@synthryn/sypi-ext",
  "@synthryn/sypi-google-oauth",
  "@synthryn/sypi-stdin",
]);

function isUnavailableEntry(entry: IndexEntry): boolean {
  if (
    UNSHIPPED_NAMES.has(entry.name) ||
    UNSHIPPED_PACKAGES.has(entry.extension) ||
    BUILT_IN_NAMES.has(entry.name) ||
    BUILT_IN_PACKAGES.has(entry.extension)
  )
    return true;
  return false;
}

function installableIndex(index: ExtensionIndex): ExtensionIndex {
  return { ...index, extensions: index.extensions.filter((entry) => !isUnavailableEntry(entry)) };
}

/** Product-owned surfaces are runtime capabilities, not extension installs. */
export function readIndex(cwd: string, projectTrusted = false): ExtensionIndex {
  return installableIndex(readProductCatalog(cwd, projectTrusted));
}

/**
 * Seed the global copy of the index from the product seed when absent.
 * Write-only-when-absent, so a user's edits survive a restart. A version 1
 * copy seeded earlier is migrated to v2 in place.
 */
export function seedIndex(): void {
  const target = join(stateDir(DOMAIN), INDEX_FILE);
  if (existsSync(target)) {
    const onDisk = readLegacyIndexFile(target);
    if (onDisk !== undefined) {
      const migrated = migrateIndex(onDisk);
      if (migrated !== undefined) {
        writeFileSync(target, `${JSON.stringify(installableIndex(migrated), null, 2)}\n`);
      }
    }
    return;
  }
  // An empty read means the seed is absent or malformed in this layout;
  // seeding an empty copy would shadow a later good seed in the layered read.
  const defaults = readProductSeedCatalog();
  if (defaults.extensions.length === 0) return;
  writeFileSync(target, `${JSON.stringify(installableIndex(defaults), null, 2)}\n`);
}

function readLegacyIndexFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Load the index later-wins: package defaults, global state, project override. */
export function readSeedCatalog(): ExtensionIndex {
  return readProductSeedCatalog();
}

/** The package-layer source string an index entry installs as. */
export function entrySource(entry: IndexEntry): string {
  return entry.source.kind === "bundled" ? entry.source.path : entry.source.spec;
}

export {
  checkoutSourceForEntry,
  gitSourceForEntry,
  installSourceForEntry,
  resolveGitSourceForCwd,
} from "./source-routes.ts";

/** Is this source fetched rather than read from disk where it already sits? */
export function isRemoteSource(source: string): boolean {
  return SOURCE_SCHEME.test(source);
}

/** Does `argument` name a source directly rather than an index entry? */
export function looksLikeSource(argument: string): boolean {
  return isRemoteSource(argument) || argument.startsWith(".") || isAbsolute(argument);
}

/** The bare display name of a source spec: package name, git leaf, or path base. */
export function sourceName(source: string): string {
  if (source.startsWith("npm:")) {
    const name = source.slice("npm:".length);
    const at = name.lastIndexOf("@");
    return at > 0 ? name.slice(0, at) : name;
  }
  if (source.startsWith("git:")) {
    const spec = source.slice("git:".length).split("#", 1)[0] ?? "";
    const at = spec.lastIndexOf("@");
    const path = at > 0 && !spec.slice(at + 1).includes("/") ? spec.slice(0, at) : spec;
    const leaf = path.split("/").at(-1) ?? path;
    return leaf.endsWith(".git") ? leaf.slice(0, -4) : leaf;
  }
  try {
    return basename(resolve(source));
  } catch {
    return source;
  }
}

/** The package.json fields a synthesized row shows. */
export interface InstalledManifest {
  readonly name?: string;
  readonly description?: string;
  readonly author?: string;
  readonly license?: string;
  readonly extensionApi?: string;
  readonly tags?: string[];
  readonly keywords?: string[];
}

/**
 * The managed install directory of a source under `<agentDir>`, mirroring the
 * package manager's user-scope layout (package-install-npm getNpmInstallRoot
 * and package-install-git getGitInstallPath with scope "user").
 */
function installedPackageDir(source: string, agentDir: string): string | undefined {
  if (source.startsWith("npm:")) {
    const name = source.slice("npm:".length);
    const at = name.lastIndexOf("@");
    const packageName = at > 0 ? name.slice(0, at) : name;
    return join(agentDir, "npm", "node_modules", packageName);
  }
  if (source.startsWith("git:")) {
    const fullSpec = source.slice("git:".length);
    const separator = fullSpec.indexOf("#");
    const spec = separator < 0 ? fullSpec : fullSpec.slice(0, separator);
    const directory = separator < 0 ? undefined : fullSpec.slice(separator + 1);
    const at = spec.lastIndexOf("@");
    const path = at > 0 && !spec.slice(at + 1).includes("/") ? spec.slice(0, at) : spec;
    const slash = path.indexOf("/");
    if (slash <= 0) return undefined;
    const root = join(agentDir, "git", path.slice(0, slash), path.slice(slash + 1));
    if (directory === undefined) return root;
    const resolvedRoot = resolve(root);
    const resolvedDirectory = resolve(root, directory);
    return resolvedDirectory === resolvedRoot ||
      resolvedDirectory.startsWith(`${resolvedRoot}${sep}`)
      ? resolvedDirectory
      : undefined;
  }
  try {
    return resolve(source);
  } catch {
    return undefined;
  }
}

/** A string array field is honored only when every entry is a string. */
function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? value
    : undefined;
}

/** Best-effort read of an installed package's manifest; undefined on any failure. */
export function installedManifest(source: string, agentDir: string): InstalledManifest | undefined {
  const dir = installedPackageDir(source, agentDir);
  if (dir === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const record = parsed as Record<string, unknown>;
    const sypi =
      typeof record["sypi"] === "object" && record["sypi"] !== null
        ? (record["sypi"] as Record<string, unknown>)
        : undefined;
    const keywords = stringArray(record["keywords"]);
    const tags = sypi === undefined ? undefined : stringArray(sypi["tags"]);
    return {
      ...(typeof record["name"] === "string" ? { name: record["name"] } : {}),
      ...(typeof record["description"] === "string" ? { description: record["description"] } : {}),
      ...(typeof record["author"] === "string" ? { author: record["author"] } : {}),
      ...(typeof record["license"] === "string" ? { license: record["license"] } : {}),
      ...(keywords === undefined ? {} : { keywords }),
      ...(tags === undefined ? {} : { tags }),
      ...(sypi !== undefined && typeof sypi["extensionApi"] === "string"
        ? { extensionApi: sypi["extensionApi"] }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * The tags an entry row derives for a package: declared sypi tags first, then
 * npm keywords, each lowercased and trimmed, empties and duplicates dropped.
 */
export function deriveEntryTags(
  declared: readonly string[] | undefined,
  keywords: readonly string[] | undefined,
): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const source of [declared ?? [], keywords ?? []]) {
    for (const raw of source) {
      const tag = raw.toLowerCase().trim();
      if (tag === "" || seen.has(tag)) continue;
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

/** A catalog row synthesized for an installed source the index does not cover. */
export function synthesizeEntry(source: string, agentDir: string): IndexEntry {
  const manifest = installedManifest(source, agentDir);
  const name = sourceName(source);
  const tags = deriveEntryTags(manifest?.tags, manifest?.keywords);
  // The v2 schema makes requirements optional but the Static type keeps the
  // property required; a synthesized row has no catalog metadata, so the value
  // stays absent and the pane reads it as "unknown".
  const entry: Omit<IndexEntry, "requirements"> & {
    readonly requirements: ExtensionRequirement[] | undefined;
  } = {
    name,
    extension: name,
    summary: manifest?.description ?? "",
    extensionApi: manifest?.extensionApi ?? "",
    source: { kind: "remote", spec: source },
    requirements: undefined,
    author: manifest?.author ?? "unknown",
    ...(manifest?.license === undefined ? {} : { license: manifest.license }),
    ...(tags.length === 0 ? {} : { tags }),
  };
  return entry as IndexEntry;
}

interface Settings {
  packages?: unknown;
  [key: string]: unknown;
}

function readSettings(path: string): Settings | undefined {
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Settings)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The install list as written today; entries may be strings or filter objects. */
function installedSources(settings: Settings): string[] {
  const list = settings.packages;
  if (!Array.isArray(list)) return [];
  const sources: string[] = [];
  for (const item of list) {
    if (typeof item === "string") sources.push(item);
    else if (typeof item === "object" && item !== null) {
      const source = (item as { source?: unknown }).source;
      if (typeof source === "string") sources.push(source);
    }
  }
  return sources;
}

function sameSource(a: string, b: string): boolean {
  if (a === b) return true;
  // Equivalent relative local sources still count as installed.
  const local = (s: string): string | undefined => (SOURCE_SCHEME.test(s) ? undefined : resolve(s));
  const ra = local(a);
  const rb = local(b);
  return ra !== undefined && rb !== undefined && ra === rb;
}

export interface InstallList {
  readonly path: string;
  readonly sources: readonly string[];
}

/** Read the install list, or undefined when the settings file is unreadable. */
export function readInstallList(): InstallList | undefined {
  const path = settingsPath();
  const settings = readSettings(path);
  return settings === undefined ? undefined : { path, sources: installedSources(settings) };
}

export function isInstalled(list: InstallList, source: string): boolean {
  return list.sources.some((existing) => sameSource(existing, source));
}

function writeSettings(path: string, settings: Settings): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}

export type ListEdit = "added" | "removed" | "updated" | "unchanged";

function entryMatches(item: unknown, source: string): boolean {
  if (typeof item === "string") return sameSource(item, source);
  if (typeof item === "object" && item !== null) {
    const existing = (item as { source?: unknown }).source;
    return typeof existing === "string" && sameSource(existing, source);
  }
  return false;
}

/** The exact entry an add writes: a bare source, or the source plus its index range. */
function addedEntry(source: string, indexedExtensionApi: string | undefined): unknown {
  return indexedExtensionApi === undefined ? source : { source, extensionApi: indexedExtensionApi };
}

/**
 * Add or drop a source in the install list, leaving every other setting
 * untouched. Returns undefined when the file is unreadable — clobbering a
 * user's settings to install an extension is never the right trade.
 */
export function editInstallList(
  source: string,
  add: boolean,
  indexedExtensionApi?: string,
): ListEdit | undefined {
  const path = settingsPath();
  const settings = readSettings(path);
  if (settings === undefined) return undefined;
  const list = Array.isArray(settings.packages) ? [...(settings.packages as unknown[])] : [];
  const at = list.findIndex((item) => entryMatches(item, source));
  if (add) {
    if (at >= 0) {
      if (indexedExtensionApi === undefined) return "unchanged";
      const existing = list[at];
      if (
        typeof existing === "object" &&
        existing !== null &&
        (existing as { extensionApi?: unknown }).extensionApi === indexedExtensionApi
      ) {
        return "unchanged";
      }
      if (typeof existing === "string") {
        list[at] = { source: existing, extensionApi: indexedExtensionApi };
      } else if (typeof existing === "object" && existing !== null) {
        list[at] = { ...existing, extensionApi: indexedExtensionApi };
      } else {
        return undefined;
      }
      writeSettings(path, { ...settings, packages: list });
      return "updated";
    }
    list.push(addedEntry(source, indexedExtensionApi));
  } else {
    if (at < 0) return "unchanged";
    list.splice(at, 1);
  }
  writeSettings(path, { ...settings, packages: list });
  return add ? "added" : "removed";
}

export type ListUndo = "removed" | "kept";

/** Is this entry still exactly the shape {@link editInstallList} added? */
function isAddedEntry(item: unknown, source: string, indexedExtensionApi?: string): boolean {
  if (indexedExtensionApi === undefined) return item === source;
  if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
  const record = item as Record<string, unknown>;
  return (
    Object.keys(record).length === 2 &&
    record["source"] === source &&
    record["extensionApi"] === indexedExtensionApi
  );
}

/**
 * Drop the entry a failed install added. The file is re-read first and only an
 * entry that still looks exactly like the one the install wrote is removed, so
 * an edit that landed in between is left alone rather than thrown away.
 * Returns "kept" when the entry is gone or no longer ours, and undefined when
 * the file became unreadable.
 */
export function undoInstallListAdd(
  source: string,
  indexedExtensionApi?: string,
): ListUndo | undefined {
  const path = settingsPath();
  const settings = readSettings(path);
  if (settings === undefined) return undefined;
  const list = Array.isArray(settings.packages) ? [...(settings.packages as unknown[])] : [];
  const at = list.findIndex((item) => entryMatches(item, source));
  if (at < 0) return "kept";
  if (!isAddedEntry(list[at], source, indexedExtensionApi)) return "kept";
  list.splice(at, 1);
  writeSettings(path, { ...settings, packages: list });
  return "removed";
}

type SypiExtensionDeclaration =
  | { readonly status: "declared"; readonly manifest: SypiExtensionManifest }
  | { readonly status: "missing" }
  | { readonly status: "legacy" }
  | { readonly status: "unsafe" }
  | { readonly status: "invalid" }
  | { readonly status: "unreadable" };

function readSypiExtensionManifest(dir: string): SypiExtensionDeclaration {
  try {
    const parsed = parseSypiPackageManifest(readFileSync(join(dir, "package.json"), "utf8"));
    if (parsed.status === "invalid") {
      if (parsed.issue === "missing-extension-api") return { status: "missing" };
      if (parsed.issue === "legacy-namespace") return { status: "legacy" };
      if (parsed.issue === "unsafe-entry") return { status: "unsafe" };
      return { status: "invalid" };
    }
    return parsed.status === "valid" && parsed.manifest.kind === "extension"
      ? { status: "declared", manifest: parsed.manifest }
      : { status: "missing" };
  } catch {
    return { status: "unreadable" };
  }
}

function localPackageName(source: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const name = (parsed as Record<string, unknown>)["name"];
    return typeof name === "string" ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Refuse package identities removed from the product while their source remains under test. */
export function unshippedSourceRefusal(source: string): string | undefined {
  let name: string | undefined;
  if (UNSHIPPED_NAMES.has(source)) name = source;
  else if (source.startsWith("npm:")) name = source.slice(4).split("@", 1)[0];
  else if (!isRemoteSource(source)) name = localPackageName(resolve(source));
  return name !== undefined && UNSHIPPED_NAMES.has(name)
    ? `${name} is not shipped in this build`
    : undefined;
}

/**
 * Why a directory cannot be installed as a sypi extension, or undefined when
 * it can. A package that declares no range is refused here rather than at
 * load: this is the one moment the author can still be told what to add.
 */
export function declarationRefusal(dir: string, indexedRange?: string): string | undefined {
  const unshipped = unshippedSourceRefusal(dir);
  if (unshipped !== undefined) return unshipped;
  if (!existsSync(join(dir, "package.json"))) {
    return `${dir} has no package.json - an installable extension carries one declaring "sypi": { "extensionApi": "<range>" }`;
  }
  const manifest = readSypiExtensionManifest(dir);
  if (manifest.status === "unreadable")
    return `${dir} has an unreadable package.json - fix it before installing`;
  if (manifest.status === "missing") {
    return `${dir} declares no extension-api range - add "extensionApi": "<range>" to its sypi manifest`;
  }
  if (manifest.status === "legacy") {
    return `${dir} uses a legacy manifest namespace - remove pi, piConfig, or sypiConfig and declare sypi.extensionApi`;
  }
  if (manifest.status === "unsafe") {
    return `${dir} has an unsafe sypi manifest entry - use package-relative paths without URLs, traversal, or platform escapes`;
  }
  if (manifest.status === "invalid") {
    return `${dir} has an invalid sypi package manifest - define extensionApi and a non-empty extensions array`;
  }
  const declared = manifest.manifest.extensionApi;
  if (declared.trim() === "") {
    return `${dir} declares no extension-api range - add "extensionApi": "<range>" to its sypi manifest`;
  }
  if (!isValidExtensionApiRange(declared)) {
    return `${dir} has an invalid extension-api range ${declared} - use major.minor comparators`;
  }
  if (!satisfiesExtensionApi(EXTENSION_API_VERSION, declared)) {
    return `${dir} needs extension api ${declared} but this build is ${EXTENSION_API_VERSION} - update the extension, or run a build in its range`;
  }
  if (indexedRange !== undefined && declared !== indexedRange) {
    return `${dir} declares extension api ${declared} but the index says ${indexedRange} - update the index or package so they agree`;
  }
  return undefined;
}

export type GateWrite = "enabled" | "forgotten" | "untouched";

/** Does the profile's extension gate mention `name` in either list? */
function mentionsGate(gate: unknown, name: string): boolean {
  if (typeof gate !== "object" || gate === null) return false;
  const lists = [
    (gate as Record<string, unknown>)["enabled"],
    (gate as Record<string, unknown>)["disabled"],
  ];
  return lists.some((list) => Array.isArray(list) && list.some((entry) => entry === name));
}

/**
 * Record an install or removal in the active profile's extension gate,
 * through the host's name-based gate-edit API. A whitelist gate is frozen
 * against the names that existed when it was written, so an install writes
 * the choice into the gate; a profile with no gate is left alone.
 */
export function recordChoice(name: string, installed: boolean, cwd: string): GateWrite {
  if (installed) {
    if (gateAllows(name, { cwd })) return "untouched";
    setGateEntry(name, "allow", { cwd });
    return "enabled";
  }

  // Removal forgets the name rather than disabling it: a blacklist entry
  // left behind would silently disable the extension again on reinstall.
  const profile = readProfileDocument(getAgentDir(), resolveActiveProfileName(cwd));
  if (profile === undefined || !mentionsGate(profile["extensions"], name)) return "untouched";
  setGateEntry(name, "clear", { cwd });
  return "forgotten";
}

/** The name a profile gate uses for an entry module: its directory, or its stem. */
function gateName(entryPath: string, source: string): string {
  const file = basename(entryPath);
  const stem = file.slice(0, file.length - extname(file).length);
  if (stem !== "index") return stem;
  const parent = dirname(entryPath);
  return parent === "." ? basename(source) : basename(parent);
}

/** The gate names a declared package on disk contributes, by its directory. */
function gateNamesFromDir(dir: string): string[] {
  const declaration = readSypiExtensionManifest(dir);
  if (declaration.status !== "declared") return [];
  const declared = declaration.manifest.extensions;
  if (declared === undefined) return [];
  return [...new Set(declared.map((entryPath) => gateName(entryPath, dir)))];
}

/**
 * The gate names a source contributes. An index entry names its own; a local
 * package is read from disk; a fetched remote source is read from the managed
 * install layout once the fetch has run.
 */
export function gateNamesFor(source: string, cwd: string, projectTrusted = false): string[] {
  const entry = readIndex(cwd, projectTrusted).extensions.find(
    (candidate) => entrySource(candidate) === source,
  );
  if (entry !== undefined) return [entry.extension];
  if (isRemoteSource(source)) {
    const dir = installedPackageDir(source, getAgentDir());
    return dir === undefined || !existsSync(dir) ? [] : gateNamesFromDir(dir);
  }
  if (!existsSync(source)) return [];
  return gateNamesFromDir(source);
}

export type { IndexEntry, ExtensionIndex, ExtensionRequirement };
export { searchIndex };
