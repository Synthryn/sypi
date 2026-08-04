import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const caches: string[] = [];

interface PackedPackage {
  readonly integrity: string;
  readonly files: readonly { readonly path: string }[];
}

interface CatalogEntry {
  readonly name: string;
  readonly source: { readonly kind: string; readonly spec?: string; readonly integrity?: string };
  readonly requirements: readonly { readonly kind: string; readonly name: string }[];
}

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

function packed(): PackedPackage {
  const cache = mkdtempSync(join(tmpdir(), "sypi-openrouter-npm-"));
  caches.push(cache);
  const stdout = execFileSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"],
    { cwd: PACKAGE_DIR, encoding: "utf8", env: { ...process.env, npm_config_cache: cache } },
  );
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    throw new Error("openrouter package did not pack once");
  }
  const entry = parsed[0];
  if (typeof entry !== "object" || entry === null) {
    throw new Error("openrouter pack result is invalid");
  }
  return entry as PackedPackage;
}

function catalogOpenRouter(): CatalogEntry {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || !("extensions" in parsed)) {
    throw new Error("extension catalog is invalid");
  }
  const entries = (parsed as { extensions: unknown }).extensions;
  if (!Array.isArray(entries)) throw new Error("extension catalog entries are invalid");
  const openrouter = entries.find(
    (entry): entry is CatalogEntry =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as { name?: unknown }).name === "openrouter",
  );
  if (openrouter === undefined) throw new Error("openrouter is absent from extension catalog");
  return openrouter;
}

describe("sypi-openrouter package", () => {
  it("ships only its owned runtime and matches its immutable catalog record", () => {
    expect(existsSync(join(ROOT, "extensions/sypi-openrouter"))).toBe(false);
    const archive = packed();
    const catalog = catalogOpenRouter();

    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "index.ts",
      "package.json",
      "settings.ts",
    ]);
    expect(catalog.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-openrouter@0.3.0",
      integrity: archive.integrity,
    });
    expect(catalog.requirements).toEqual([
      { kind: "system-tool", name: "npm" },
      { kind: "external-account", name: "OpenRouter account for authenticated routing" },
    ]);
    expect(readFileSync(join(PACKAGE_DIR, "index.ts"), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
  });
});
