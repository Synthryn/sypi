import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { optionalLibrariesForTarget } from "../scripts/build-binaries.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const workflow = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");

describe("release native libraries", () => {
  it("embeds the vanilla SQLite library only in macOS payloads", () => {
    expect(optionalLibrariesForTarget("darwin-arm64")).toEqual(["libsqlite3", "vec0"]);
    expect(optionalLibrariesForTarget("darwin-x64")).toEqual(["libsqlite3", "vec0"]);
    expect(optionalLibrariesForTarget("linux-x64")).toEqual(["vec0"]);
    expect(optionalLibrariesForTarget("win32-x64")).toEqual(["vec0"]);
  });

  it("vendors native libraries before building and accepting release binaries", () => {
    const libraries = workflow.indexOf("npm run vendor:libraries -- --all");
    const binaries = workflow.indexOf("npm run vendor:binaries -- --all");
    const acceptance = workflow.indexOf("npm run acceptance:natives");
    const build = workflow.indexOf("npm run build:binaries");

    expect(libraries).toBeGreaterThan(-1);
    expect(binaries).toBeGreaterThan(libraries);
    expect(acceptance).toBeGreaterThan(binaries);
    expect(build).toBeGreaterThan(acceptance);
  });
});
