import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PUBLISHED_PACKAGES } from "../../tooling/release/published-packages.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function readObject(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(ROOT, path), "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not an object`);
  }
  return parsed as Record<string, unknown>;
}

function objectField(record: Record<string, unknown>, field: string): Record<string, unknown> {
  const value = record[field];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${field} is not an object`);
  }
  return value as Record<string, unknown>;
}

interface OptionalCatalogEntry {
  readonly extension: string;
  readonly extensionApi: string;
  readonly official: boolean;
  readonly source: {
    readonly kind: string;
    readonly spec?: string;
  };
}

interface OptionalPackageManifest {
  readonly name: string;
  readonly version: string;
  readonly sypi: {
    readonly extensionApi: string;
    readonly extensions: readonly string[];
  };
}

function packageManifests(directory: string): readonly OptionalPackageManifest[] {
  const manifests: OptionalPackageManifest[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "examples") continue;
    const path = join(directory, entry.name);
    const manifestPath = join(path, "package.json");
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(`${manifestPath} is not an object`);
      }
      const manifest = parsed as OptionalPackageManifest;
      if ("sypi" in manifest && "name" in manifest && "version" in manifest) {
        manifests.push(manifest);
      }
    } catch {
      manifests.push(...packageManifests(path));
    }
  }
  return manifests;
}

function optionalCatalog(): readonly OptionalCatalogEntry[] {
  const catalog = readObject("packages/coding-agent/src/core/catalog/index.json");
  const entries = catalog["extensions"];
  if (!Array.isArray(entries)) throw new Error("extension catalog has no entries array");
  return entries as OptionalCatalogEntry[];
}

function sourceFiles(directory: string): readonly string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

describe("official optional package workspace", () => {
  it("is an npm workspace kept in lock metadata and aggregate typechecking", () => {
    const manifest = readObject("package.json");
    const lockRoot = objectField(objectField(readObject("package-lock.json"), "packages"), "");
    const typecheck = readFileSync(join(ROOT, "tsconfig.packages.json"), "utf8");

    expect(manifest["workspaces"]).toEqual(
      expect.arrayContaining(["packages/extensions/core/*", "packages/extensions/optional/*"]),
    );
    expect(lockRoot["workspaces"]).toEqual(
      expect.arrayContaining(["packages/extensions/core/*", "packages/extensions/optional/*"]),
    );
    expect(typecheck).toContain('"packages/extensions/**/*.ts"');
  });

  it("backs each official catalog entry with an independently versioned package", () => {
    const manifests = packageManifests(join(ROOT, "packages"));
    const byName = new Map(manifests.map((manifest) => [manifest.name, manifest]));

    for (const entry of optionalCatalog()) {
      if (!entry.official) continue;
      expect(entry.source.kind, entry.extension).toBe("remote");
      expect(entry.source.spec, entry.extension).toMatch(
        new RegExp(`^npm:${entry.extension.replaceAll("/", "\\/")}@0\\.4\\.0$`, "u"),
      );
      const manifest = byName.get(entry.extension);
      expect(manifest, entry.extension).toBeDefined();
      if (manifest === undefined) continue;
      expect(manifest.version, entry.extension).toBe("0.4.0");
      expect(manifest.sypi.extensionApi, entry.extension).toBe(entry.extensionApi);
      expect(manifest.sypi.extensions.length, entry.extension).toBeGreaterThan(0);
    }
  });

  it("releases the standalone product and every official optional from one inventory", () => {
    const released = new Set(PUBLISHED_PACKAGES.map((entry) => entry.name));
    expect(released).toContain("@synthryn/sypi-coding-agent");
    const official = optionalCatalog().filter((entry) => entry.official);
    for (const entry of official) expect(released, entry.extension).toContain(entry.extension);
  });

  it("keeps the product package runnable with no optional package installed", () => {
    const product = readObject("packages/coding-agent/package.json");
    const dependencies = {
      ...objectField(product, "dependencies"),
      ...objectField(product, "optionalDependencies"),
    };
    const officialNames = optionalCatalog()
      .filter((entry) => entry.official)
      .map((entry) => entry.extension);

    for (const name of officialNames) expect(dependencies[name], name).toBeUndefined();
    for (const source of sourceFiles(join(ROOT, "packages/coding-agent/src"))) {
      expect(readFileSync(source, "utf8"), source).not.toContain("packages/extensions/");
    }
  });
});
