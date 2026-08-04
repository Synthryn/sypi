/**
 * The product-owned extension catalog: a v1 faithful copy of the legacy
 * sypi-ext index schema and read/validate semantics.
 *
 * The catalog seed (index.json beside this module) is the source of truth for
 * installable sypi extensions; copy-assets ships it into the package build
 * next to the compiled output. This wave only establishes the home and its
 * loader — the v2 schema, the 40 call sites, and state-layering redesign are
 * the catalog workstream's follow-up.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { isValidExtensionApiRange } from "../../extension-api.ts";
import { projectOverrideDir, stateDir } from "../paths.ts";

const SourceSchema = Type.Object({
  kind: Type.Literal("remote"),
  spec: Type.String(),
  integrity: Type.Optional(Type.String({ pattern: "^sha512-[A-Za-z0-9+/]+={0,2}$" })),
});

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

/** Source spec an official entry must pin: an exact bare npm range. */
const EXACT_NPM_SOURCE = /^npm:(?:@[^/@\s]+\/)?[^/@\s]+@\d+\.\d+\.\d+$/u;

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

/** The seed shipped with the package, resolved next to this module's output. */
const DEFAULT_INDEX_PATH = join(import.meta.dirname, INDEX_FILE);

/**
 * Read and validate one catalog file. Returns undefined for an absent,
 * unreadable, or malformed file — a later layer or the seed answers instead.
 */
export function readCatalogFile(path: string): ExtensionIndex | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Check(IndexSchema, parsed) && hasValidOfficialMetadata(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Official entries carry the load-bearing release contract: an exact pinned
 * npm source with integrity, a both-ends extension-api range, and the npm
 * system tool. Anything else fails closed rather than being advertised.
 */
export function hasValidOfficialMetadata(index: ExtensionIndex): boolean {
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
 * Load the catalog later-wins: package seed, global state, project override.
 * Matches the legacy v1 layering; the last valid layer answers.
 */
export function readCatalog(cwd: string, projectTrusted = false): ExtensionIndex {
  const override = projectTrusted ? projectOverrideDir(cwd) : undefined;
  const layers = [
    DEFAULT_INDEX_PATH,
    join(stateDir(DOMAIN), INDEX_FILE),
    ...(override === undefined ? [] : [join(override, DOMAIN, INDEX_FILE)]),
  ];
  let index: ExtensionIndex = { version: 1, extensions: [] };
  for (const layer of layers) {
    const loaded = readCatalogFile(layer);
    if (loaded !== undefined) index = loaded;
  }
  return installableIndex(index);
}
