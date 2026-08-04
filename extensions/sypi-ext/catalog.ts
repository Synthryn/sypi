/**
 * The extension index and the install list it writes to.
 *
 * Two install paths, both first class: a name resolved through the index we
 * publish, and a source spec typed straight through. The second is what keeps
 * the first honest — an index that starts gatekeeping is one a user routes
 * around, and nothing breaks when they do.
 *
 * The index schema is the product catalog's v2 shape (version 2): entries
 * carry core/tokenCost/category/tags/homepage/docs/repository/author/
 * license, `source.spec` accepts git sources, and `source.integrity` is an
 * install-time verified contract. A version 1 state copy is migrated in
 * place by {@link seedIndex} on the version integer.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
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
  resolveProfile,
  setGateEntry,
  type ToggleGate,
  writeProfile,
} from "../../core/profile.ts";
import { projectOverrideDir, settingsPath, stateDir } from "@synthryn/sypi-coding-agent";

/** sha512 tarball integrity (npm) or a 40-hex commit sha (git). */
const INTEGRITY_PATTERN = "^(?:sha512-[A-Za-z0-9+/]+={0,2}|[0-9a-f]{40})$";

const NpmSourceSchema = Type.Object({
  kind: Type.Literal("remote"),
  spec: Type.String(),
  integrity: Type.Optional(Type.String({ pattern: INTEGRITY_PATTERN })),
});

/** Code that ships in the product binary; nothing is fetched. */
const BundledSourceSchema = Type.Object({
  kind: Type.Literal("bundled"),
  path: Type.String({ minLength: 1 }),
});

const SourceSchema = Type.Union([NpmSourceSchema, BundledSourceSchema]);

const RequirementKindSchema = Type.Union([
  Type.Literal("external-account"),
  Type.Literal("api-key"),
  Type.Literal("token"),
  Type.Literal("password"),
  Type.Literal("system-tool"),
  Type.Literal("runtime"),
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
  core: Type.Optional(Type.Boolean()),
  tokenCost: Type.Optional(Type.Number({ minimum: 0 })),
  category: Type.Optional(Type.String()),
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  homepage: Type.Optional(Type.String()),
  docs: Type.Optional(Type.String()),
  repository: Type.Optional(Type.String()),
  author: Type.Optional(Type.String()),
  license: Type.Optional(Type.String()),
});

const IndexSchema = Type.Object({
  version: Type.Literal(2),
  extensions: Type.Array(EntrySchema),
});

export type IndexEntry = Static<typeof EntrySchema>;
export type ExtensionIndex = Static<typeof IndexSchema>;
export type ExtensionRequirement = Static<typeof RequirementSchema>;

/** Source specs the package layer accepts verbatim; anything else is a path. */
const SOURCE_SCHEME = /^(?:npm:|git:|https?:\/\/|ssh:\/\/|git:\/\/)/u;
/** An official entry's npm pin: an exact bare range on the npm source. */
const EXACT_NPM_SOURCE = /^npm:(?:@[^/@\s]+\/)?[^/@\s]+@\d+\.\d+\.\d+$/u;
/** An official entry's git pin: host/path with a ref. */
const GIT_SOURCE = /^git:[^\s@]+@[^\s]+$/u;
/** The commit sha a git source pins must be a full 40-hex sha. */
const COMMIT_SHA = /^[0-9a-f]{40}$/u;
const NPM_INTEGRITY = /^sha512-[A-Za-z0-9+/]+={0,2}$/u;

const INDEX_FILE = "index.json";
const DOMAIN = "ext";
const UNSHIPPED_NAMES = new Set(["mysql", "sypi-mysql"]);
const UNSHIPPED_PACKAGES = new Set(["sypi-mysql"]);

function isUnavailableEntry(entry: IndexEntry): boolean {
  if (UNSHIPPED_NAMES.has(entry.name) || UNSHIPPED_PACKAGES.has(entry.extension)) return true;
  return false;
}

function installableIndex(index: ExtensionIndex): ExtensionIndex {
  return { ...index, extensions: index.extensions.filter((entry) => !isUnavailableEntry(entry)) };
}

/**
 * The product catalog seed, resolved repo-relatively. The package build
 * stages it into the bundled kit's core mirror and the build rewrites this
 * specifier to the mirror, so the same path resolves in a checkout, an npm
 * install, and a binary deployment.
 */
const PRODUCT_SEED = "packages/coding-agent/src/core/catalog/index.json";
const defaultIndexPath = join(import.meta.dirname, "..", "..", PRODUCT_SEED);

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
    if (entry.source.kind !== "remote") return false;
    const spec = entry.source.spec;
    const integrity = entry.source.integrity;
    if (integrity === undefined) return false;
    const npmPin = EXACT_NPM_SOURCE.test(spec) && NPM_INTEGRITY.test(integrity);
    const gitPin = GIT_SOURCE.test(spec) && COMMIT_SHA.test(integrity);
    if (!npmPin && !gitPin) return false;
    if (!isValidExtensionApiRange(entry.extensionApi)) return false;
    const terms = entry.extensionApi.trim().split(/\s+/u);
    if (
      !terms.some((term) => term.startsWith(">=")) ||
      !terms.some((term) => term.startsWith("<"))
    ) {
      return false;
    }
    return entry.requirements.some((requirement) => {
      if (requirement.kind !== "system-tool") return false;
      if (npmPin) return requirement.name === "npm";
      return requirement.name === "git" || requirement.name === "git on PATH";
    });
  });
}

/** The v1 on-disk shape, kept for migration on the version integer. */
const LegacySourceSchema = Type.Object({
  kind: Type.Literal("remote"),
  spec: Type.String(),
  integrity: Type.Optional(Type.String({ pattern: "^sha512-[A-Za-z0-9+/]+={0,2}$" })),
});

const LegacyRequirementKindSchema = Type.Union([
  Type.Literal("external-account"),
  Type.Literal("api-key"),
  Type.Literal("token"),
  Type.Literal("password"),
  Type.Literal("system-tool"),
]);

const LegacyRequirementSchema = Type.Object({
  kind: LegacyRequirementKindSchema,
  name: Type.String({ minLength: 1, pattern: "\\S" }),
});

const LegacyEntrySchema = Type.Object({
  name: Type.String(),
  extension: Type.String(),
  summary: Type.String(),
  extensionApi: Type.String(),
  source: LegacySourceSchema,
  requirements: Type.Array(LegacyRequirementSchema),
  official: Type.Optional(Type.Literal(true)),
});

const LegacyIndexSchema = Type.Object({
  version: Type.Literal(1),
  extensions: Type.Array(LegacyEntrySchema),
});

/**
 * Migrate a version 1 index document to the v2 shape, or undefined when the
 * input is not a valid v1 document. Every v1 field is preserved; the v2
 * fields default to their absent value (core false, no curated metadata),
 * so a user's v1 state copy survives the shape bump with its edits intact.
 */
export function migrateIndex(legacy: unknown): ExtensionIndex | undefined {
  if (!Check(LegacyIndexSchema, legacy)) return undefined;
  return {
    version: 2,
    extensions: legacy.extensions.map((entry) => ({
      name: entry.name,
      extension: entry.extension,
      summary: entry.summary,
      extensionApi: entry.extensionApi,
      source: entry.source,
      requirements: entry.requirements,
      ...(entry.official === undefined ? {} : { official: entry.official }),
      core: false,
    })),
  };
}

/**
 * Search entries over the v2 indexable fields — name, summary, category,
 * and tags. A query matches when every whitespace-separated term appears,
 * case-insensitively, in at least one of those fields. An empty query
 * matches everything.
 */
export function searchIndex(index: ExtensionIndex, query: string): IndexEntry[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term !== "");
  if (terms.length === 0) return index.extensions;
  return index.extensions.filter((entry) => {
    const haystack = [entry.name, entry.summary, entry.category ?? "", ...(entry.tags ?? [])]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * Seed the global copy of the index from the bundle when absent. Write-only-
 * when-absent, so a user's edits and a future refresh both survive a restart.
 * A version 1 copy seeded by an earlier product is migrated to v2 in place —
 * the v2 reader rejects unknown versions, so leaving it would strand the
 * user's copy behind the bundle. Migration branches on the version integer
 * and preserves every v1 field.
 */
export function seedIndex(): void {
  const target = join(stateDir(DOMAIN), INDEX_FILE);
  const defaults = readIndexFile(defaultIndexPath);
  if (defaults === undefined) return;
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
  writeFileSync(target, `${JSON.stringify(installableIndex(defaults), null, 2)}\n`);
}

/** Read and validate one v1 index file; undefined for absent or malformed. */
function readLegacyIndexFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Load the index later-wins: package defaults, global state, project override. */
export function readIndex(cwd: string, projectTrusted = false): ExtensionIndex {
  const override = projectTrusted ? projectOverrideDir(cwd) : undefined;
  const layers = [
    defaultIndexPath,
    join(stateDir(DOMAIN), INDEX_FILE),
    ...(override === undefined ? [] : [join(override, DOMAIN, INDEX_FILE)]),
  ];
  let index: ExtensionIndex = { version: 2, extensions: [] };
  for (const layer of layers) {
    const loaded = readIndexFile(layer);
    if (loaded !== undefined) index = loaded;
  }
  return installableIndex(index);
}

/** The package-layer source string an index entry installs as. */
export function entrySource(entry: IndexEntry): string {
  return entry.source.kind === "bundled" ? entry.source.path : entry.source.spec;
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
  // Explicit local sources compare resolved so equivalent relative entries
  // still count as installed.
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
  const gate = resolveProfile(cwd, projectTrusted)?.extensions;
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
  if (declared === undefined) return [];
  return [...new Set(declared.map((entryPath) => gateName(entryPath, source)))];
}
