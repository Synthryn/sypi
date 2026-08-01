import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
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
  const cache = mkdtempSync(join(tmpdir(), "sypi-minimax-provider-npm-"));
  caches.push(cache);
  const stdout = execFileSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"],
    { cwd: PACKAGE_DIR, encoding: "utf8", env: { ...process.env, npm_config_cache: cache } },
  );
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || parsed.length !== 1)
    throw new Error("minimax provider package did not pack once");
  return parsed[0] as PackedPackage;
}

function catalogMinimaxProvider(): CatalogEntry {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "extensions/sypi-ext/index.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || !("extensions" in parsed)) {
    throw new Error("extension catalog is invalid");
  }
  const entries = (parsed as { extensions: unknown }).extensions;
  if (!Array.isArray(entries)) throw new Error("extension catalog entries are invalid");
  const entry = entries.find(
    (value): value is CatalogEntry =>
      typeof value === "object" &&
      value !== null &&
      (value as { name?: unknown }).name === "minimax-provider",
  );
  if (entry === undefined) throw new Error("minimax provider is absent from extension catalog");
  return entry;
}

describe("sypi-minimax-provider package", () => {
  it("ships only runnable public-SDK files with immutable install metadata", () => {
    const archive = packed();
    const catalog = catalogMinimaxProvider();

    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "index.d.ts",
      "index.js",
      "package.json",
    ]);
    expect(catalog.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-minimax-provider@0.2.0",
      integrity: archive.integrity,
    });
    expect(catalog.requirements).toContainEqual({ kind: "system-tool", name: "npm" });
    expect(catalog.requirements).toContainEqual({
      kind: "external-account",
      name: "MiniMax account",
    });
  });
});
