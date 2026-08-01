import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(join(process.cwd(), ".github/workflows/release.yml"), "utf8");

describe("release native libraries", () => {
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
