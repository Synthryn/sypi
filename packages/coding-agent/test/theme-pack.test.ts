import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { discoverAndLoadExtensions } from "../src/core/extensions/loader.ts";
import { parseSypiPackageManifest } from "../src/core/package-manifest.ts";
import { loadThemeFromPath } from "../src/modes/interactive/theme/theme.ts";

const PACK_ROOT = fileURLToPath(new URL("../../theme-pack-ember", import.meta.url));
const CATALOG_PATH = fileURLToPath(new URL("../src/core/catalog/index.json", import.meta.url));
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-theme-pack-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("optional Ember theme pack", () => {
  it("has a catalog-bound, independently packed official artifact", () => {
    const catalog = JSON.parse(readFileSync(CATALOG_PATH, "utf8")) as {
      extensions: Array<{
        name: string;
        official?: boolean;
        extensionApi: string;
        source: { kind: string; spec: string; integrity?: string };
        requirements: Array<{ kind: string; name: string }>;
      }>;
    };
    const entry = catalog.extensions.find((candidate) => candidate.name === "ember");
    expect(entry).toMatchObject({
      name: "ember",
      extension: "@synthryn/sypi-theme-pack-ember",
      summary: "optional Ember terminal theme pack",
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-theme-pack-ember@0.4.0",
        integrity:
          "sha512-8sgvDd07uiNn7L3C8vVlJdUxM25dibGX87FNzX3+yUhP8TaccpKgglEvg5oVwWvGJFQD4qZYRS1/MLpzYFVXfQ==",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
      core: false,
    });
    const packDir = tempDir();
    const output = execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--offline", "--pack-destination", packDir],
      {
        cwd: PACK_ROOT,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: join(packDir, "npm-cache") },
      },
    );
    const packed = JSON.parse(output) as Array<{
      files: Array<{ path: string }>;
      filename: string;
    }>;
    expect(packed[0]?.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",
      "THIRD-PARTY-NOTICES",
      "gallery.json",
      "index.js",
      "package.json",
      "themes/ember.json",
    ]);
    const filename = packed[0]?.filename;
    if (filename === undefined) throw new Error("theme pack did not pack once");
    // The catalog pins the decompressed tar stream: identical on every
    // platform, unlike the gzip wrapper npm's own integrity hashes.
    const integrity = `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(packDir, filename))))
      .digest("base64")}`;
    expect(integrity).toBe(entry?.source.integrity);
    expect(readFileSync(join(PACK_ROOT, "index.js"), "utf8")).not.toContain("core/");
  });

  it("declares a bounded API range and a validated theme resource", () => {
    const manifest = parseSypiPackageManifest(
      readFileSync(join(PACK_ROOT, "package.json"), "utf8"),
    );

    expect(manifest.status).toBe("valid");
    if (manifest.status !== "valid" || manifest.manifest.kind !== "extension") return;
    expect(manifest.manifest.extensionApi).toBe(">=0.3 <0.4");
    expect(manifest.manifest.themes).toEqual(["themes/*.json"]);
    expect(loadThemeFromPath(join(PACK_ROOT, "themes", "ember.json")).name).toBe("ember");
  });

  it("loads only when explicitly configured as an extension path", async () => {
    const result = await discoverAndLoadExtensions([PACK_ROOT], tempDir(), tempDir());

    expect(result.errors).toEqual([]);
    expect(result.extensions).toHaveLength(1);
  });
});
