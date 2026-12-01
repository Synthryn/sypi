import { readFileSync } from "node:fs";
import type { PackageCatalog } from "./catalog.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

/** A named set of official packages a person can install together. */
export interface CatalogBundle {
  readonly id: string;
  readonly title: string;
  /** A short name of the icon the client draws for it (`code`, `cloud`...). */
  readonly icon: string;
  readonly description: string;
  /** Catalog package ids, in the order they are offered. */
  readonly plugins: readonly string[];
}
interface BundleCatalog {
  readonly schemaVersion: 1;
  readonly bundles: readonly CatalogBundle[];
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/u;

/** Validate a bundle file against the packages catalog: every member must be an official package. */
export function parseBundleCatalog(value: unknown, packages: PackageCatalog): BundleCatalog {
  if (!isRecord(value) || value["schemaVersion"] !== 1 || !Array.isArray(value["bundles"]))
    throw new Error("Invalid bundle catalog");
  if (value["bundles"].length > 32) throw new Error("Too many bundles");
  const listed: readonly unknown[] = value["bundles"];
  const official = new Set(
    packages.packages.filter(({ provenance }) => provenance === "official").map(({ id }) => id),
  );
  const seen = new Set<string>();
  const bundles: CatalogBundle[] = [];
  for (const bundle of listed) {
    const entry: Record<string, unknown> = isRecord(bundle) ? bundle : {};
    const { id, title, icon, description, plugins } = entry;
    if (
      typeof id !== "string" ||
      !SLUG.test(id) ||
      typeof title !== "string" ||
      title === "" ||
      title.length > 64 ||
      typeof icon !== "string" ||
      !SLUG.test(icon) ||
      typeof description !== "string" ||
      description === "" ||
      description.length > 256 ||
      !Array.isArray(plugins) ||
      plugins.length === 0 ||
      plugins.length > 32
    )
      throw new Error(`Invalid bundle: ${String(id)}`);
    if (seen.has(id)) throw new Error(`Duplicate bundle: ${id}`);
    seen.add(id);
    const members = new Set<string>();
    const memberList: readonly unknown[] = plugins;
    for (const plugin of memberList) {
      if (typeof plugin !== "string" || !official.has(plugin))
        throw new Error(`Bundle ${id} names a package that is not an official catalog package`);
      if (members.has(plugin)) throw new Error(`Bundle ${id} lists ${plugin} twice`);
      members.add(plugin);
    }
    bundles.push({ id, title, icon, description, plugins: [...members] });
  }
  return { schemaVersion: 1, bundles };
}

/** The bundles shipped next to the packages catalog at `directory` (its `catalog/` folder). */
export function readBundleCatalog(directory: string, packages: PackageCatalog): BundleCatalog {
  return parseBundleCatalog(
    JSON.parse(readFileSync(`${directory}/bundles.json`, "utf8")),
    packages,
  );
}
