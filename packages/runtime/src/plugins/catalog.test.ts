import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "vitest";
import {
  catalogManifestMatches,
  catalogProvenanceLabel,
  parsePackageCatalog,
  readBundledPackageCatalog,
} from "./catalog.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";

test("bundled catalog pins the exact shipped source manifests without approving artifacts", () => {
  const catalog = readBundledPackageCatalog();
  // Every shipped optional package is catalogued exactly once.
  assert.deepEqual(
    catalog.packages.map((entry) => entry.id).toSorted(),
    readdirSync(new URL("../../../../plugins/", import.meta.url), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted(),
  );
  assert.ok(catalog.packages.length > 0, "the catalog lists bundled packages");
  for (const entry of catalog.packages) {
    const manifest = JSON.parse(
      readFileSync(
        new URL(`../../../../plugins/${entry.id}/sypi-plugin.json`, import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    assert.ok(catalogManifestMatches(entry, manifest), entry.id);
    assert.equal(
      catalogManifestMatches(entry, {
        ...manifest,
        requestedCapabilities: [...manifest.requestedCapabilities, "changed"],
      }),
      false,
    );
    assert.equal(catalogManifestMatches({ ...entry, version: "9.0.0" }, manifest), false);
  }
});
test("catalog rejects malformed versions digests and duplicate identities", () => {
  const catalog = readBundledPackageCatalog();
  const entry = catalog.packages[0];
  assert.ok(entry);
  for (const change of [
    { version: "latest" },
    { manifestSha256: "sha256:abc" },
    { artifactSha256: "sha256:abc" },
    { source: "file:///etc/passwd" },
    { provenance: "verified" },
  ]) {
    assert.throws(() => parsePackageCatalog({ ...catalog, packages: [{ ...entry, ...change }] }));
  }
  assert.throws(() => parsePackageCatalog({ ...catalog, packages: [entry, entry] }));
  assert.doesNotThrow(() => parsePackageCatalog(catalog));
});
test("official curation and community attribution never claim signed artifacts", () => {
  const entry = readBundledPackageCatalog().packages[0];
  assert.ok(entry);
  assert.equal(catalogProvenanceLabel(entry), "Official (bundled catalog) — unsigned");
  assert.equal(
    catalogProvenanceLabel({ ...entry, provenance: "community" }),
    "Community — unsigned",
  );
});
