import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isRecord, oneOf } from "../../../protocol/src/value-guards.ts";

export interface CatalogEntry {
  readonly id: string;
  readonly origin: string;
  readonly version: string;
  readonly provenance: "official" | "community";
  readonly description: string;
  readonly source: string;
  readonly manifestSha256: string;
  readonly artifactSha256: string;
  /** The package provides the delegation tools a person may let run without asking. */
  readonly delegation?: true;
}
export interface PackageCatalog {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly packages: readonly CatalogEntry[];
}

/** Validate one catalog-shaped entry; shared by the bundled catalog and hosted index. */
export function parseCatalogEntry(entry: unknown): CatalogEntry {
  if (
    !isRecord(entry) ||
    typeof entry["id"] !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,127}$/u.test(entry["id"]) ||
    typeof entry["origin"] !== "string" ||
    !entry["origin"] ||
    entry["origin"].length > 256 ||
    typeof entry["version"] !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(entry["version"]) ||
    !oneOf(["official", "community"], entry["provenance"]) ||
    typeof entry["description"] !== "string" ||
    !entry["description"] ||
    entry["description"].length > 2048 ||
    typeof entry["source"] !== "string" ||
    entry["source"].length > 4096 ||
    typeof entry["manifestSha256"] !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(entry["manifestSha256"]) ||
    typeof entry["artifactSha256"] !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(entry["artifactSha256"]) ||
    (entry["delegation"] !== undefined && entry["delegation"] !== true)
  )
    throw new Error("Invalid catalog package");
  const source = new URL(entry["source"]);
  if (source.protocol !== "https:" || source.username || source.password || source.hash)
    throw new Error("Invalid catalog source");
  return {
    id: entry["id"],
    origin: entry["origin"],
    version: entry["version"],
    provenance: entry["provenance"],
    description: entry["description"],
    source: entry["source"],
    manifestSha256: entry["manifestSha256"],
    artifactSha256: entry["artifactSha256"],
    ...(entry["delegation"] === true ? { delegation: true } : {}),
  };
}

/** Catalog metadata is not an artifact signature or permission grant. */
export function parsePackageCatalog(value: unknown): PackageCatalog {
  if (
    !isRecord(value) ||
    value["schemaVersion"] !== 1 ||
    typeof value["revision"] !== "number" ||
    !Number.isSafeInteger(value["revision"]) ||
    value["revision"] < 1 ||
    !Array.isArray(value["packages"]) ||
    value["packages"].length > 128
  )
    throw new Error("Invalid package catalog");
  const identities = new Set<string>();
  const packages: CatalogEntry[] = [];
  const listed: readonly unknown[] = value["packages"];
  for (const item of listed) {
    const entry = parseCatalogEntry(item);
    const identity = JSON.stringify([entry.origin, entry.id]);
    if (identities.has(identity)) throw new Error("Duplicate catalog package");
    identities.add(identity);
    packages.push(entry);
  }
  return { schemaVersion: 1, revision: value["revision"], packages };
}

export function readBundledPackageCatalog(): PackageCatalog {
  return parsePackageCatalog(
    JSON.parse(readFileSync(new URL("../../../../catalog/packages.json", import.meta.url), "utf8")),
  );
}

/** A package by what it calls itself and by its archive's digest. */
export interface PackageBytes {
  readonly origin: string;
  readonly id: string;
  readonly digest: string;
}

const packageName = ({ origin, id }: Pick<PackageBytes, "origin" | "id">) =>
  JSON.stringify([origin, id]);
let pins: ReadonlyMap<string, string> | undefined;
const officialPins = () =>
  (pins ??= new Map(
    readBundledPackageCatalog()
      .packages.filter(({ provenance }) => provenance === "official")
      .map((entry) => [packageName(entry), entry.artifactSha256]),
  ));

/** Whether this version's catalog pins exactly these bytes as an official package. */
export const pinsOfficial = (bytes: PackageBytes): boolean =>
  officialPins().get(packageName(bytes)) === bytes.digest;

/** Whether the package calls itself one of the official ones, which proves nothing. */
export const namesOfficial = (name: Pick<PackageBytes, "origin" | "id">): boolean =>
  officialPins().has(packageName(name));

/** Whether `manifest` (the archive's own parsed JSON) is the manifest `entry` pins. */
export function catalogManifestMatches(entry: CatalogEntry, manifest: unknown): boolean {
  if (!isRecord(manifest) || !isRecord(manifest["identity"])) return false;
  const identity = manifest["identity"];
  return (
    identity["id"] === entry.id &&
    identity["origin"] === entry.origin &&
    identity["version"] === entry.version &&
    entry.manifestSha256 ===
      `sha256:${createHash("sha256").update(JSON.stringify(manifest)).digest("hex")}`
  );
}
