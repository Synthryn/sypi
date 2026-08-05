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
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import {
  EXTENSION_API_VERSION,
  getAgentDir,
  isValidExtensionApiRange,
  parseSypiPackageManifest,
  satisfiesExtensionApi,
  readSeedCatalog,
  migrateIndex,
  searchIndex,
  readCatalog as readIndex,
  settingsPath,
  stateDir,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  gateAllows,
  readProfileDocument,
  resolveActiveProfileName,
  setGateEntry,
} from "@synthryn/sypi-coding-agent/extension-api";
/** Source specs the package layer accepts verbatim; anything else is a path. */
const SOURCE_SCHEME = /^(?:npm:|git:|https?:\/\/|ssh:\/\/|git:\/\/)/u;
const INDEX_FILE = "index.json";
const DOMAIN = "ext";
const UNSHIPPED_NAMES = new Set(["mysql", "sypi-mysql"]);
const UNSHIPPED_PACKAGES = new Set(["sypi-mysql"]);
function isUnavailableEntry(entry) {
  if (UNSHIPPED_NAMES.has(entry.name) || UNSHIPPED_PACKAGES.has(entry.extension)) return true;
  return false;
}
function installableIndex(index) {
  return { ...index, extensions: index.extensions.filter((entry) => !isUnavailableEntry(entry)) };
}
/**
 * Seed the global copy of the index from the product seed when absent.
 * Write-only-when-absent, so a user's edits survive a restart. A version 1
 * copy seeded earlier is migrated to v2 in place.
 */
export function seedIndex() {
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
  const defaults = readSeedCatalog();
  if (defaults.extensions.length === 0) return;
  writeFileSync(target, `${JSON.stringify(installableIndex(defaults), null, 2)}\n`);
}
function readLegacyIndexFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}
/** Load the index later-wins: package defaults, global state, project override. */
export { readIndex };
/** The package-layer source string an index entry installs as. */
export function entrySource(entry) {
  return entry.source.kind === "bundled" ? entry.source.path : entry.source.spec;
}
/** Is this source fetched rather than read from disk where it already sits? */
export function isRemoteSource(source) {
  return SOURCE_SCHEME.test(source);
}
/** Does `argument` name a source directly rather than an index entry? */
export function looksLikeSource(argument) {
  return isRemoteSource(argument) || argument.startsWith(".") || isAbsolute(argument);
}
function readSettings(path) {
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}
/** The install list as written today; entries may be strings or filter objects. */
function installedSources(settings) {
  const list = settings.packages;
  if (!Array.isArray(list)) return [];
  const sources = [];
  for (const item of list) {
    if (typeof item === "string") sources.push(item);
    else if (typeof item === "object" && item !== null) {
      const source = item.source;
      if (typeof source === "string") sources.push(source);
    }
  }
  return sources;
}
function sameSource(a, b) {
  if (a === b) return true;
  // Equivalent relative local sources still count as installed.
  const local = (s) => (SOURCE_SCHEME.test(s) ? undefined : resolve(s));
  const ra = local(a);
  const rb = local(b);
  return ra !== undefined && rb !== undefined && ra === rb;
}
/** Read the install list, or undefined when the settings file is unreadable. */
export function readInstallList() {
  const path = settingsPath();
  const settings = readSettings(path);
  return settings === undefined ? undefined : { path, sources: installedSources(settings) };
}
export function isInstalled(list, source) {
  return list.sources.some((existing) => sameSource(existing, source));
}
function writeSettings(path, settings) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}
function entryMatches(item, source) {
  if (typeof item === "string") return sameSource(item, source);
  if (typeof item === "object" && item !== null) {
    const existing = item.source;
    return typeof existing === "string" && sameSource(existing, source);
  }
  return false;
}
/** The exact entry an add writes: a bare source, or the source plus its index range. */
function addedEntry(source, indexedExtensionApi) {
  return indexedExtensionApi === undefined ? source : { source, extensionApi: indexedExtensionApi };
}
/**
 * Add or drop a source in the install list, leaving every other setting
 * untouched. Returns undefined when the file is unreadable — clobbering a
 * user's settings to install an extension is never the right trade.
 */
export function editInstallList(source, add, indexedExtensionApi) {
  const path = settingsPath();
  const settings = readSettings(path);
  if (settings === undefined) return undefined;
  const list = Array.isArray(settings.packages) ? [...settings.packages] : [];
  const at = list.findIndex((item) => entryMatches(item, source));
  if (add) {
    if (at >= 0) {
      if (indexedExtensionApi === undefined) return "unchanged";
      const existing = list[at];
      if (
        typeof existing === "object" &&
        existing !== null &&
        existing.extensionApi === indexedExtensionApi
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
/** Is this entry still exactly the shape {@link editInstallList} added? */
function isAddedEntry(item, source, indexedExtensionApi) {
  if (indexedExtensionApi === undefined) return item === source;
  if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
  const record = item;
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
export function undoInstallListAdd(source, indexedExtensionApi) {
  const path = settingsPath();
  const settings = readSettings(path);
  if (settings === undefined) return undefined;
  const list = Array.isArray(settings.packages) ? [...settings.packages] : [];
  const at = list.findIndex((item) => entryMatches(item, source));
  if (at < 0) return "kept";
  if (!isAddedEntry(list[at], source, indexedExtensionApi)) return "kept";
  list.splice(at, 1);
  writeSettings(path, { ...settings, packages: list });
  return "removed";
}
function readSypiExtensionManifest(dir) {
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
function localPackageName(source) {
  try {
    const parsed = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const name = parsed["name"];
    return typeof name === "string" ? name : undefined;
  } catch {
    return undefined;
  }
}
/** Refuse package identities removed from the product while their source remains under test. */
export function unshippedSourceRefusal(source) {
  let name;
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
export function declarationRefusal(dir, indexedRange) {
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
/** Does the profile's extension gate mention `name` in either list? */
function mentionsGate(gate, name) {
  if (typeof gate !== "object" || gate === null) return false;
  const lists = [gate["enabled"], gate["disabled"]];
  return lists.some((list) => Array.isArray(list) && list.some((entry) => entry === name));
}
/**
 * Record an install or removal in the active profile's extension gate,
 * through the host's name-based gate-edit API. A whitelist gate is frozen
 * against the names that existed when it was written, so an install writes
 * the choice into the gate; a profile with no gate is left alone.
 */
export function recordChoice(name, installed, cwd) {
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
/**
 * Installed extensions the active profile's gate is hiding, and whether the
 * gate is a whitelist — the case worth explaining.
 */
export function gatedOffInstalls(cwd, projectTrusted = false) {
  const list = readInstallList();
  if (list === undefined) return { names: [], whitelist: false };
  const names = new Set();
  for (const source of list.sources) {
    for (const name of gateNamesFor(source, cwd, projectTrusted)) {
      if (!gateAllows(name, { cwd, projectTrusted })) names.add(name);
    }
  }
  const profile = readProfileDocument(getAgentDir(), resolveActiveProfileName(cwd, projectTrusted));
  const gate = profile?.["extensions"];
  return {
    names: [...names].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    whitelist: typeof gate === "object" && gate !== null && "enabled" in gate,
  };
}
/** The name a profile gate uses for an entry module: its directory, or its stem. */
function gateName(entryPath, source) {
  const file = basename(entryPath);
  const stem = file.slice(0, file.length - extname(file).length);
  if (stem !== "index") return stem;
  const parent = dirname(entryPath);
  return parent === "." ? basename(source) : basename(parent);
}
/**
 * The gate names a source contributes. An index entry names its own; a local
 * package is read from disk; a fetched source is not on disk yet.
 */
export function gateNamesFor(source, cwd, projectTrusted = false) {
  const entry = readIndex(cwd, projectTrusted).extensions.find(
    (candidate) => entrySource(candidate) === source,
  );
  if (entry !== undefined) return [entry.extension];
  if (isRemoteSource(source) || !existsSync(source)) return [];
  const declaration = readSypiExtensionManifest(source);
  if (declaration.status !== "declared") return [];
  const declared = declaration.manifest.extensions;
  if (declared === undefined) return [];
  return [...new Set(declared.map((entryPath) => gateName(entryPath, source)))];
}
export { searchIndex };
