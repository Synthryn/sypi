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

/** Validate one catalog-shaped entry; shared by the bundled catalog and hosted index. */
export function parseCatalogEntry(entry: unknown): CatalogEntry {
  if (
    !entry ||
    typeof entry !== "object" ||
    typeof (entry as CatalogEntry).id !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,127}$/u.test((entry as CatalogEntry).id) ||
    typeof (entry as CatalogEntry).origin !== "string" ||
    !(entry as CatalogEntry).origin ||
    (entry as CatalogEntry).origin.length > 256 ||
    typeof (entry as CatalogEntry).version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test((entry as CatalogEntry).version) ||
    !["official", "community"].includes((entry as CatalogEntry).provenance) ||
    typeof (entry as CatalogEntry).description !== "string" ||
    !(entry as CatalogEntry).description ||
    (entry as CatalogEntry).description.length > 2048 ||
    typeof (entry as CatalogEntry).source !== "string" ||
    (entry as CatalogEntry).source.length > 4096 ||
    typeof (entry as CatalogEntry).manifestSha256 !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test((entry as CatalogEntry).manifestSha256) ||
    typeof (entry as CatalogEntry).artifactSha256 !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test((entry as CatalogEntry).artifactSha256)
  )
    throw new Error("Invalid catalog package");
  const checked = entry as CatalogEntry;
  const source = new URL(checked.source);
  if (source.protocol !== "https:" || source.username || source.password || source.hash)
    throw new Error("Invalid catalog source");
  return checked;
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
    parseCatalogEntry(entry);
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
