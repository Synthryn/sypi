/**
 * The product-owned extension catalog: the v2 schema, seed, layered read,
 * and the integrity/search hooks the install flow and the /extensions
 * picker consume.
 *
 * The catalog seed (index.json beside this module) is the source of truth
 * for installable sypi extensions; copy-assets ships it into the package
 * build next to the compiled output.
 *
 * v2 is a breaking on-disk shape (version 1 -> 2). Entries gain
 * core/tokenCost/category/tags/homepage/docs/repository/author/license,
 * `source.spec` accepts git sources as first-class, and `source.integrity`
 * becomes an install-time verified contract (npm tarball sha512 or git
 * commit sha) instead of display-only metadata. Version 1 copies are
 * rejected and must move to v2 on the version integer — see
 * {@link migrateIndex}.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
// Leaf import: the extension-api barrel reaches back into this module (via
// extension-api/catalog), and this file's top-level-awaited seed must never
// sit inside that cycle.
import { isValidExtensionApiRange } from "../../extension-api/version.ts";
import { projectOverrideDir, stateDir } from "../paths.ts";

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
  requirements: Type.Optional(Type.Array(RequirementSchema)),
  official: Type.Optional(Type.Literal(true)),
  core: Type.Optional(Type.Boolean()),
  tokenCost: Type.Optional(Type.Number({ minimum: 0 })),
  category: Type.Optional(Type.String()),
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  homepage: Type.Optional(Type.String()),
  docs: Type.Optional(Type.String()),
  repository: Type.Optional(Type.String()),
  author: Type.String({ minLength: 1 }),
  license: Type.Optional(Type.String()),
});

const IndexSchema = Type.Object({
  version: Type.Literal(2),
  extensions: Type.Array(EntrySchema),
});

export type IndexEntry = Static<typeof EntrySchema>;
export type ExtensionIndex = Static<typeof IndexSchema>;
export type ExtensionRequirement = Static<typeof RequirementSchema>;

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
  return UNSHIPPED_NAMES.has(entry.name) || UNSHIPPED_PACKAGES.has(entry.extension);
}

function installableIndex(index: ExtensionIndex): ExtensionIndex {
  return { ...index, extensions: index.extensions.filter((entry) => !isUnavailableEntry(entry)) };
}

/** The seed shipped with the package, resolved next to this module's output. */
const DEFAULT_INDEX_PATH = join(import.meta.dirname, INDEX_FILE);

/**
 * Read and validate one catalog file. Returns undefined for an absent,
 * unreadable, or malformed file — a later layer or the seed answers instead.
 * A version 1 copy is an unknown version and is rejected here; the seeder
 * migrates it on the version integer (see {@link migrateIndex}).
 */
export function readCatalogFile(path: string): ExtensionIndex | undefined {
  try {
    return validateIndex(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

function validateIndex(parsed: unknown): ExtensionIndex | undefined {
  return Check(IndexSchema, parsed) && hasValidOfficialMetadata(parsed) ? parsed : undefined;
}

/** The slice of Bun's global this module reads, so no runtime type is imported. */
interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function embeddedCatalogBlob(): EmbeddedBlob | undefined {
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const files = (candidate as { embeddedFiles?: unknown }).embeddedFiles;
  if (!Array.isArray(files)) return undefined;
  return (files as readonly EmbeddedBlob[]).find((file) =>
    file.name.startsWith("catalog-index-json-"),
  );
}

/**
 * The seed carried inside a compiled binary. build-binaries.ts stages the
 * shipped index.json as an embedded asset because {@link DEFAULT_INDEX_PATH}
 * resolves into the binary's virtual tree, where no seed file exists; without
 * this a compiled build sees an empty catalog.
 */
export async function readEmbeddedSeedCatalog(): Promise<ExtensionIndex | undefined> {
  const blob = embeddedCatalogBlob();
  if (blob === undefined) return undefined;
  try {
    return validateIndex(JSON.parse(Buffer.from(await blob.arrayBuffer()).toString("utf8")));
  } catch {
    return undefined;
  }
}

// Resolved once at load: the readers below are synchronous, and the embedded
// seed never changes within a process.
const EMBEDDED_SEED = await readEmbeddedSeedCatalog();

/**
 * The product-owned seed alone, without any state layer: exactly what a build
 * ships. The bundling step resolves the default core set from this, so a
 * user's catalog edits never change the set embedded in the binary.
 */
export function readSeedCatalog(): ExtensionIndex {
  return readCatalogFile(DEFAULT_INDEX_PATH) ?? EMBEDDED_SEED ?? { version: 2, extensions: [] };
}

/** Does this spec pin a git source with a ref? */
function isGitSource(spec: string): boolean {
  return GIT_SOURCE.test(spec);
}

/**
 * Official entries carry the load-bearing release contract: an exact pinned
 * source with integrity (an npm exact spec with a sha512 tarball hash, or a
 * git spec with a ref and a full commit sha), a both-ends extension-api
 * range, and the matching system tool. Anything else fails closed rather
 * than being advertised.
 */
export function hasValidOfficialMetadata(index: ExtensionIndex): boolean {
  return index.extensions.every((entry) => {
    if (entry.official !== true) return true;
    if (entry.source.kind !== "remote") return false;
    const spec = entry.source.spec;
    const integrity = entry.source.integrity;
    if (integrity === undefined) return false;
    const npmPin = EXACT_NPM_SOURCE.test(spec) && NPM_INTEGRITY.test(integrity);
    const gitPin = isGitSource(spec) && COMMIT_SHA.test(integrity);
    if (!npmPin && !gitPin) return false;
    if (!isValidExtensionApiRange(entry.extensionApi)) return false;
    const terms = entry.extensionApi.trim().split(/\s+/u);
    if (
      !terms.some((term) => term.startsWith(">=")) ||
      !terms.some((term) => term.startsWith("<"))
    ) {
      return false;
    }
    if (entry.requirements === undefined) return false;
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
 * Migrate a version 1 catalog document to the v2 shape, or undefined when
 * the input is not a valid v1 document. Every v1 field is preserved; the
 * v2 fields default to their absent value (core false, no curated metadata),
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
      // v1 predates the author field; "unknown" is the honest default.
      author: "unknown",
    })),
  };
}

/** The fetched-verification values the package layer exposes after a fetch. */
export interface FetchedIntegrity {
  /**
   * sha512 of the decompressed tarball (its tar stream) an npm fetch
   * produced, with the sha512- prefix. The tar bytes are what the catalog
   * pins: the gzip wrapper differs between platforms for identical content.
   */
  readonly sha512?: string;
  /** The full commit sha a git fetch resolved its ref to (40 hex). */
  readonly commitSha?: string;
}

/**
 * Verify an entry's recorded integrity against what a fetch actually
 * produced. Fail-closed: a remote entry with no recorded integrity, a fetch
 * that exposes nothing comparable, or any mismatch refuses the entry.
 */
export function verifyIntegrity(entry: IndexEntry, fetched: FetchedIntegrity): boolean {
  if (entry.source.kind !== "remote" || entry.source.integrity === undefined) return false;
  if (entry.source.spec.startsWith("git:")) return entry.source.integrity === fetched.commitSha;
  return entry.source.integrity === fetched.sha512;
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
 * Load the catalog later-wins: package seed, global state, project override.
 * The last valid layer answers; unknown versions are rejected, so a version
 * 1 global copy contributes nothing until the seeder migrates it.
 */
export function readCatalog(cwd: string, projectTrusted = false): ExtensionIndex {
  const override = projectTrusted ? projectOverrideDir(cwd) : undefined;
  const layers = [
    join(stateDir(DOMAIN), INDEX_FILE),
    ...(override === undefined ? [] : [join(override, DOMAIN, INDEX_FILE)]),
  ];
  // The seed layer reads through readSeedCatalog so a compiled binary answers
  // from its embedded copy rather than an absent file.
  let index: ExtensionIndex = readSeedCatalog();
  for (const layer of layers) {
    const loaded = readCatalogFile(layer);
    if (loaded !== undefined) index = loaded;
  }
  return installableIndex(index);
}
