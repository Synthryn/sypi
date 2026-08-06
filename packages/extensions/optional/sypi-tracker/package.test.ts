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

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

describe("sypi-tracker package", () => {
  it("ships public files and matches immutable consent catalog record", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-tracker-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync(
        "npm",
        ["pack", "--json", "--ignore-scripts", "--offline", "--pack-destination", cache],
        {
          cwd: PACKAGE_DIR,
          encoding: "utf8",
          env: { ...process.env, npm_config_cache: join(cache, "npm-cache") },
        },
      ),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("tracker package did not pack once");
    const archive = packed[0] as { filename: string; files: Array<{ path: string }> };
    // The catalog pins the decompressed tar stream: identical on every
    // platform, unlike the gzip wrapper npm's own integrity hashes.
    const integrity = `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(cache, archive.filename))))
      .digest("base64")}`;
    const catalog: unknown = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    );
    const record = (catalog as { extensions: unknown[] }).extensions.find(
      (entry): entry is { extension: string; source: unknown; requirements: unknown } =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { extension?: unknown }).extension === "@synthryn/sypi-tracker",
    );
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",

      "README.md",

      "THIRD-PARTY-NOTICES",
      "index.d.ts",
      "index.js",
      "package.json",
    ]);
    expect(record?.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-tracker@0.4.0",
      integrity,
    });
    expect(record?.requirements).toEqual([
      { kind: "system-tool", name: "npm" },
      { kind: "system-tool", name: "GitHub CLI (gh) on PATH" },
      { kind: "external-account", name: "GitHub account authenticated with gh auth login" },
    ]);
    expect(readFileSync(join(PACKAGE_DIR, "index.js"), "utf8")).not.toContain("../../");
    expect(existsSync(join(ROOT, "extensions", "sypi-tracker"))).toBe(false);
  });
});
