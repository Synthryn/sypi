/**
 * The extension index and the install list it writes to.
 *
 * Two install paths, both first class: a name resolved through the index we
 * publish, and a source spec typed straight through. The second is what keeps
 * the first honest — an index that starts gatekeeping is one a user routes
 * around, and nothing breaks when they do.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import {
  EXTENSION_API_VERSION,
  isValidExtensionApiRange,
  parseSypiPackageManifest,
  satisfiesExtensionApi,
  type SypiExtensionManifest,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  activeProfile,
  gateAllows,
  readProfile,
  setGateEntry,
  type ToggleGate,
  writeProfile,
} from "../../core/profile.ts";
import { projectOverrideDir, settingsPath, stateDir } from "../../core/paths.ts";

const SourceSchema = Type.Union([
  Type.Object({ kind: Type.Literal("bundled"), path: Type.String() }),
  Type.Object({
    kind: Type.Literal("remote"),
    spec: Type.String(),
    integrity: Type.Optional(Type.String({ pattern: "^sha512-[A-Za-z0-9+/]+={0,2}$" })),
  }),
]);

const RequirementKindSchema = Type.Union([
  Type.Literal("external-account"),
  Type.Literal("api-key"),
  Type.Literal("token"),
  Type.Literal("password"),
  Type.Literal("system-tool"),
]);

const RequirementSchema = Type.Object({
  kind: RequirementKindSchema,
  name: Type.String({ minLength: 1, pattern: "\\S" }),
});

const EntrySchema = Type.Object({
  name: Type.String(),
  extension: Type.String(),
  summary: Type.String(),
  extensionApi: Type.String(),
  source: SourceSchema,
  requirements: Type.Array(RequirementSchema),
  official: Type.Optional(Type.Literal(true)),
});

const IndexSchema = Type.Object({
  version: Type.Literal(1),
  extensions: Type.Array(EntrySchema),
});

export type IndexEntry = Static<typeof EntrySchema>;
export type ExtensionIndex = Static<typeof IndexSchema>;
export type ExtensionRequirement = Static<typeof RequirementSchema>;

/** Source specs the package layer accepts verbatim; anything else is a path. */
const SOURCE_SCHEME = /^(?:npm:|git:|https?:\/\/|ssh:\/\/|git:\/\/)/u;
const EXACT_NPM_SOURCE = /^npm:(?:@[^/@\s]+\/)?[^/@\s]+@\d+\.\d+\.\d+$/u;

const INDEX_FILE = "index.json";
const DOMAIN = "ext";
const UNSHIPPED_NAMES = new Set(["mysql", "sypi-mysql"]);
const UNSHIPPED_PACKAGES = new Set(["sypi-mysql"]);

function isUnavailableEntry(entry: IndexEntry): boolean {
  // A bundled source only works from this checkout. A released install has no
  // such tree, so it must never become an offered or persisted optional.
  if (entry.source.kind === "bundled") return true;
  if (UNSHIPPED_NAMES.has(entry.name) || UNSHIPPED_PACKAGES.has(entry.extension)) return true;
  return false;
}

function installableIndex(index: ExtensionIndex): ExtensionIndex {
  return { ...index, extensions: index.extensions.filter((entry) => !isUnavailableEntry(entry)) };
}

function bundledIndexPath(): string {
  return fileURLToPath(new URL(INDEX_FILE, import.meta.url));
}

function readIndexFile(path: string): ExtensionIndex | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Check(IndexSchema, parsed) && hasValidOfficialMetadata(parsed) ? parsed : undefined;
  } catch {
    // absent, unreadable, or malformed — a later layer or the bundle answers
    return undefined;
  }
}

function hasValidOfficialMetadata(index: ExtensionIndex): boolean {
  return index.extensions.every((entry) => {
    if (entry.official !== true) return true;
    if (entry.source.kind !== "remote" || !EXACT_NPM_SOURCE.test(entry.source.spec)) return false;
    if (entry.source.integrity === undefined) return false;
    if (!isValidExtensionApiRange(entry.extensionApi)) return false;
    const terms = entry.extensionApi.trim().split(/\s+/u);
    if (
      !terms.some((term) => term.startsWith(">=")) ||
      !terms.some((term) => term.startsWith("<"))
    ) {
      return false;
    }
    return entry.requirements.some(
      (requirement) => requirement.kind === "system-tool" && requirement.name === "npm",
    );
  });
}

/**
 * Seed the global copy of the index from the bundle when absent. Write-only-
 * when-absent, so a user's edits and a future refresh both survive a restart.
 */
export function seedIndex(): void {
  const target = join(stateDir(DOMAIN), INDEX_FILE);
  if (existsSync(target)) return;
  const bundled = readIndexFile(bundledIndexPath());
  if (bundled === undefined) return;
  writeFileSync(target, `${JSON.stringify(installableIndex(bundled), null, 2)}\n`);
}

/** Load the index later-wins: bundled defaults, global state, project override. */
export function readIndex(cwd: string, projectTrusted = false): ExtensionIndex {
  const override = projectTrusted ? projectOverrideDir(cwd) : undefined;
  const layers = [
    bundledIndexPath(),
    join(stateDir(DOMAIN), INDEX_FILE),
    ...(override === undefined ? [] : [join(override, DOMAIN, INDEX_FILE)]),
  ];
  let index: ExtensionIndex = { version: 1, extensions: [] };
  for (const layer of layers) {
    const loaded = readIndexFile(layer);
    if (loaded !== undefined) index = loaded;
  }
  return installableIndex(index);
}

/** The package-layer source string an index entry installs as. */
export function entrySource(entry: IndexEntry): string {
  if (entry.source.kind === "bundled") {
    throw new Error(`ext ${entry.name} has a checkout-relative source and is not installable`);
  }
  return entry.source.spec;
}

/** Is this source fetched rather than read from disk where it already sits? */
export function isRemoteSource(source: string): boolean {
  return SOURCE_SCHEME.test(source);
}

/** Does `argument` name a source directly rather than an index entry? */
export function looksLikeSource(argument: string): boolean {
  return isRemoteSource(argument) || argument.startsWith(".") || isAbsolute(argument);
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
  // A bundled entry is stored absolute; compare resolved so a hand-written
  // relative entry for the same directory still counts as installed.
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

/**
 * Add or drop a source in the install list, leaving every other settings field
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
  const matches = (item: unknown): boolean => {
    if (typeof item === "string") return sameSource(item, source);
    if (typeof item === "object" && item !== null) {
      const existing = (item as { source?: unknown }).source;
      return typeof existing === "string" && sameSource(existing, source);
    }
    return false;
  };
  const at = list.findIndex(matches);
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
    list.push(
      indexedExtensionApi === undefined ? source : { source, extensionApi: indexedExtensionApi },
    );
  } else {
    if (at < 0) return "unchanged";
    list.splice(at, 1);
  }
  writeSettings(path, { ...settings, packages: list });
  return add ? "added" : "removed";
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
 * it can. A package that declares no range is refused here rather than at load:
 * this is the one moment the author can still be told what to add.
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

function mentions(gate: ToggleGate, name: string): boolean {
  return (gate.enabled ?? []).includes(name) || (gate.disabled ?? []).includes(name);
}

export type GateWrite = "enabled" | "forgotten" | "untouched";

/**
 * Record an install or removal in the active profile's extension gate.
 *
 * A whitelist gate is frozen against the names that existed when it was
 * written, so an extension installed afterwards would land disabled with no
 * explanation. Installing is the user saying they want the thing; writing that
 * into the gate is bookkeeping the install owes, not a change to what a gate
 * means. A profile with no gate at all is left alone — absent means enabled,
 * and inventing a gate to say so would be noise.
 */
export function recordChoice(name: string, installed: boolean, cwd: string): GateWrite {
  const profile = readProfile(activeProfile(cwd));
  const gate = profile?.extensions;
  if (profile === undefined || gate === undefined) return "untouched";

  if (installed) {
    if (gateAllows(gate, name)) return "untouched";
    writeProfile({ ...profile, extensions: setGateEntry(gate, name, true) });
    return "enabled";
  }

  // Removal forgets the name rather than disabling it. An entry naming
  // something no longer installed is residue, and a blacklist entry left
  // behind would silently disable the extension again on reinstall.
  if (!mentions(gate, name)) return "untouched";
  const forgotten = setGateEntry(gate, name, gate.enabled === undefined);
  writeProfile({ ...profile, extensions: forgotten });
  return "forgotten";
}

/**
 * Installed extensions the active profile's gate is hiding, and whether the
 * gate is a whitelist. A whitelist is the case worth explaining: it excludes by
 * omission, so the user never wrote anything that mentions what is missing.
 */
export function gatedOffInstalls(
  cwd: string,
  projectTrusted = false,
): { names: string[]; whitelist: boolean } {
  const gate = readProfile(activeProfile(cwd))?.extensions;
  const list = readInstallList();
  if (gate === undefined || list === undefined) return { names: [], whitelist: false };
  const names = new Set<string>();
  for (const source of list.sources) {
    for (const name of gateNamesFor(source, cwd, projectTrusted)) {
      if (!gateAllows(gate, name)) names.add(name);
    }
  }
  return { names: [...names].toSorted(), whitelist: gate.enabled !== undefined };
}

/** The name a profile gate uses for an entry module: its directory, or its stem. */
function gateName(entryPath: string, source: string): string {
  const file = basename(entryPath);
  const stem = file.slice(0, file.length - extname(file).length);
  if (stem !== "index") return stem;
  const parent = dirname(entryPath);
  return parent === "." ? basename(source) : basename(parent);
}

/**
 * The gate names a source contributes. An index entry names its own; a local
 * package is read from disk. A fetched source is not on disk at install time,
 * so it contributes nothing here and is covered by the startup check instead.
 */
export function gateNamesFor(source: string, cwd: string, projectTrusted = false): string[] {
  const entry = readIndex(cwd, projectTrusted).extensions.find(
    (candidate) => entrySource(candidate) === source,
  );
  if (entry !== undefined) return [entry.extension];
  if (isRemoteSource(source) || !existsSync(source)) return [];
  const declaration = readSypiExtensionManifest(source);
  if (declaration.status !== "declared") return [];
  const declared = declaration.manifest.extensions;
  return [...new Set(declared.map((entryPath) => gateName(entryPath, source)))];
}
