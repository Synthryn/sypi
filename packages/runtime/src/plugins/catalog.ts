import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";

export interface CatalogEntry {
  readonly id: string;
  readonly origin: string;
  readonly version: string;
  readonly provenance: "official" | "community";
  readonly description: string;
  readonly source: string;
  readonly manifestSha256: string;
  readonly artifactSha256: string;
}
export interface PackageCatalog {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly packages: readonly CatalogEntry[];
}

/** Catalog metadata is not an artifact signature or permission grant. */
export function parsePackageCatalog(value: unknown): PackageCatalog {
  if (!value || typeof value !== "object") throw new Error("Invalid package catalog");
  const catalog = value as PackageCatalog;
  if (
    catalog.schemaVersion !== 1 ||
    !Number.isSafeInteger(catalog.revision) ||
    catalog.revision < 1 ||
    !Array.isArray(catalog.packages) ||
    catalog.packages.length > 128
  )
    throw new Error("Invalid package catalog");
  const identities = new Set<string>();
  for (const entry of catalog.packages) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      !/^[a-z0-9][a-z0-9-]{0,127}$/u.test(entry.id) ||
      typeof entry.origin !== "string" ||
      !entry.origin ||
      entry.origin.length > 256 ||
      typeof entry.version !== "string" ||
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(entry.version) ||
      !["official", "community"].includes(entry.provenance) ||
      typeof entry.description !== "string" ||
      !entry.description ||
      entry.description.length > 2048 ||
      typeof entry.source !== "string" ||
      entry.source.length > 4096 ||
      typeof entry.manifestSha256 !== "string" ||
      !/^sha256:[a-f0-9]{64}$/u.test(entry.manifestSha256) ||
      typeof entry.artifactSha256 !== "string" ||
      !/^sha256:[a-f0-9]{64}$/u.test(entry.artifactSha256)
    )
      throw new Error("Invalid catalog package");
    const source = new URL(entry.source);
    if (source.protocol !== "https:" || source.username || source.password || source.hash)
      throw new Error("Invalid catalog source");
    const identity = JSON.stringify([entry.origin, entry.id]);
    if (identities.has(identity)) throw new Error("Duplicate catalog package");
    identities.add(identity);
  }
  return catalog;
}

export function readBundledPackageCatalog(): PackageCatalog {
  return parsePackageCatalog(
    JSON.parse(readFileSync(new URL("../../../../catalog/packages.json", import.meta.url), "utf8")),
  );
}

export function catalogManifestMatches(entry: CatalogEntry, manifest: PluginManifest): boolean {
  return (
    manifest.identity.id === entry.id &&
    manifest.identity.origin === entry.origin &&
    manifest.identity.version === entry.version &&
    entry.manifestSha256 ===
      `sha256:${createHash("sha256").update(JSON.stringify(manifest)).digest("hex")}`
  );
}

export function catalogProvenanceLabel(entry: CatalogEntry): string {
  return `${entry.provenance === "official" ? "Official (bundled catalog)" : "Community"} — unsigned`;
}
