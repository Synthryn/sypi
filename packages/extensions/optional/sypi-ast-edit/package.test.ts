import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const caches: string[] = [];

interface PackedPackage {
  readonly integrity: string;
  readonly files: readonly { readonly path: string }[];
}

interface CatalogEntry {
  readonly extension: string;
  readonly source: { readonly kind: string; readonly spec?: string; readonly integrity?: string };
  readonly requirements: readonly { readonly kind: string; readonly name: string }[];
}

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

function packed(): PackedPackage {
  const cache = mkdtempSync(join(tmpdir(), "sypi-ast-edit-npm-"));
  caches.push(cache);
  const stdout = execFileSync(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", cache],
    {
      cwd: PACKAGE_DIR,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(cache, "npm-cache") },
    },
  );
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || parsed.length !== 1)
    throw new Error("ast-edit package did not pack once");
  const report = parsed[0] as { filename: string; files: readonly { readonly path: string }[] };
  // The catalog pins the decompressed tar stream: identical on every
  // platform, unlike the gzip wrapper npm's own integrity hashes.
  return {
    integrity: `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(cache, report.filename))))
      .digest("base64")}`,
    files: report.files,
  };
}

function catalogAstEdit(): CatalogEntry {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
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
      (value as { extension?: unknown }).extension === "@synthryn/sypi-ast-edit",
  );
  if (entry === undefined) throw new Error("ast-edit is absent from extension catalog");
  return entry;
}

describe("sypi-ast-edit package", () => {
  it("ships only runnable files and matches its immutable consent catalog record", () => {
    const archive = packed();
    const catalog = catalogAstEdit();

    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",

      "README.md",

      "THIRD-PARTY-NOTICES",
      "index.d.ts",
      "index.js",
      "optional-tool.js",
      "package.json",
    ]);
    expect(catalog.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-ast-edit@0.4.0",
      integrity: archive.integrity,
    });
    expect(catalog.requirements).toContainEqual({ kind: "system-tool", name: "npm" });
    expect(catalog.requirements).toContainEqual({
      kind: "system-tool",
      name: "pinned ast-grep optional binary (explicit consent; PATH remains supported)",
    });
    expect(existsSync(join(ROOT, "extensions", "sypi-ast-edit"))).toBe(false);
  });
});
