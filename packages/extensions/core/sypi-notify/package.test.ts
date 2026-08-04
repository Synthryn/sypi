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
  const cache = mkdtempSync(join(tmpdir(), "sypi-notify-npm-"));
  caches.push(cache);
  const stdout = execFileSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"],
    {
      cwd: PACKAGE_DIR,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: cache },
    },
  );
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || parsed.length !== 1)
    throw new Error("notify package did not pack once");
  const entry = parsed[0];
  if (typeof entry !== "object" || entry === null) throw new Error("notify pack result is invalid");
  return entry as PackedPackage;
}

function catalogNotify(): CatalogEntry {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || !("extensions" in parsed)) {
    throw new Error("extension catalog is invalid");
  }
  const entries = (parsed as { extensions: unknown }).extensions;
  if (!Array.isArray(entries)) throw new Error("extension catalog entries are invalid");
  const notify = entries.find(
    (entry): entry is CatalogEntry =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as { name?: unknown }).name === "notify",
  );
  if (notify === undefined) throw new Error("notify is absent from extension catalog");
  return notify;
}

describe("sypi-notify package", () => {
  it("ships only runnable package files and matches its immutable catalog record", () => {
    const archive = packed();
    const catalog = catalogNotify();

    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "config.d.ts",
      "config.js",
      "index.d.ts",
      "index.js",
      "package.json",
      "platform.d.ts",
      "platform.js",
    ]);
    expect(catalog.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-notify@0.3.0",
      integrity: archive.integrity,
    });
    expect(catalog.requirements).toContainEqual({ kind: "system-tool", name: "npm" });
    expect(catalog.requirements).toContainEqual({
      kind: "system-tool",
      name: "notify-send on Linux",
    });
    expect(existsSync(join(ROOT, "extensions", "sypi-notify"))).toBe(false);
  });
});
