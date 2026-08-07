/**
 * Catalog surface: the v2 extension index schema, the layered read and the
 * product seed, and the integrity, migration, and search hooks the install
 * flow and extension pickers consume.
 */

/** One catalog entry. */
export type { IndexEntry } from "../core/catalog/index.ts";
/** The v2 catalog document shape. */
export type { ExtensionIndex } from "../core/catalog/index.ts";
/** One declared external requirement. */
export type { ExtensionRequirement } from "../core/catalog/index.ts";
/** The fetched-verification values the package layer exposes after a fetch. */
export type { FetchedIntegrity } from "../core/catalog/index.ts";
/** Read and validate one catalog file; undefined for absent or malformed. */
export { readCatalogFile } from "../core/catalog/index.ts";
/** The product-owned seed alone, without any state layer. */
export { readSeedCatalog } from "../core/catalog/index.ts";
/** Does the document's official metadata satisfy the release contract? */
export { hasValidOfficialMetadata } from "../core/catalog/index.ts";
/** Migrate a version 1 catalog document to the v2 shape. */
export { migrateIndex } from "../core/catalog/index.ts";
/** Verify an entry's recorded integrity against what a fetch produced. */
export { verifyIntegrity } from "../core/catalog/index.ts";
/** Search entries over the indexable fields; an empty query matches all. */
export { searchIndex } from "../core/catalog/index.ts";
/** Load the catalog later-wins: package seed, global state, project override. */
export { readCatalog } from "../core/catalog/index.ts";
