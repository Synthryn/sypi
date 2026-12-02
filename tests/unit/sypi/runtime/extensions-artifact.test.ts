import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { findCheckout } from "../../../../apps/sypi/src/runtime/extensions-artifact.ts";

const CATALOG = JSON.stringify({ schemaVersion: 1, revision: 1, packages: [] });

function layout(built: boolean): { root: string; dist: string } {
  const root = mkdtempSync(join(tmpdir(), "sypi-checkout-"));
  const dist = join(root, "dist");
  for (const catalog of [join(root, "catalog"), join(dist, "catalog")]) {
    mkdirSync(catalog, { recursive: true });
    writeFileSync(join(catalog, "packages.json"), CATALOG);
  }
  if (built) mkdirSync(join(root, ".cache", "catalog"), { recursive: true });
  mkdirSync(join(dist, "apps", "sypi", "src", "runtime"), { recursive: true });
  return { root, dist };
}

it("resolves archives against the checkout when started from its built dist", () => {
  const { root, dist } = layout(true);
  expect(findCheckout(join(dist, "apps", "sypi", "src", "runtime"))?.root).toBe(root);
});

it("resolves from the checkout itself", () => {
  const { root } = layout(true);
  expect(findCheckout(root)?.root).toBe(root);
});

it("falls back to the nearest catalog when no archives were built anywhere", () => {
  const { dist } = layout(false);
  expect(findCheckout(join(dist, "apps", "sypi", "src", "runtime"))?.root).toBe(dist);
});

it("reads the bundles beside the catalog, and offers none when the file is missing or invalid", () => {
  const real = findCheckout(process.cwd());
  expect(real?.bundles.length).toBeGreaterThan(0);
  expect(findCheckout(layout(true).root)?.bundles).toEqual([]);
  const { root } = layout(true);
  writeFileSync(join(root, "catalog", "bundles.json"), '{"schemaVersion":1,"bundles":[{}]}');
  expect(findCheckout(root)?.bundles).toEqual([]);
});
