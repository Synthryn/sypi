import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { discoverAndLoadExtensions } from "../src/core/extensions/loader.ts";
import { parseSypiPackageManifest } from "../src/core/package-manifest.ts";
import { loadThemeFromPath } from "../src/modes/interactive/theme/theme.ts";

const PACK_ROOT = fileURLToPath(new URL("../../theme-pack-ember", import.meta.url));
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
  it("declares a bounded API range and a validated theme resource", () => {
    const manifest = parseSypiPackageManifest(readFileSync(join(PACK_ROOT, "package.json"), "utf8"));

    expect(manifest.status).toBe("valid");
    if (manifest.status !== "valid" || manifest.manifest.kind !== "extension") return;
    expect(manifest.manifest.extensionApi).toBe(">=0.1 <0.2");
    expect(manifest.manifest.themes).toEqual(["themes/*.json"]);
    expect(loadThemeFromPath(join(PACK_ROOT, "themes", "ember.json")).name).toBe("ember");
  });

  it("loads only when explicitly configured as an extension path", async () => {
    const result = await discoverAndLoadExtensions([PACK_ROOT], tempDir(), tempDir());

    expect(result.errors).toEqual([]);
    expect(result.extensions).toHaveLength(1);
  });
});
