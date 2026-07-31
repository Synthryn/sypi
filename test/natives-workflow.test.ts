import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(join(process.cwd(), ".github/workflows/natives.yml"), "utf8");

describe("native hosted evidence workflow", () => {
  it("keeps Windows and macOS-arm64 behind deliberate full-matrix dispatch", () => {
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain('"macos-latest","windows-latest"');
    expect(workflow).toContain("inputs.full_matrix");
  });

  it("builds and starts host release artifact before native verdict", () => {
    const build = workflow.indexOf("npm run build:binaries -- --host");
    const artifact = workflow.indexOf("run host artifact from an empty install directory");
    const verdict = workflow.indexOf("npm run acceptance:natives");

    expect(build).toBeGreaterThan(-1);
    expect(artifact).toBeGreaterThan(build);
    expect(verdict).toBeGreaterThan(artifact);
    expect(workflow).toContain("npm run vendor:binaries -- --all");
    expect(workflow).toContain("npm run vendor:libraries");
    expect(workflow).toContain('cp "packages/coding-agent/dist/sypi$EXT" "$install/sypi$EXT"');
    expect(workflow).toContain('(cd "$install" && "./sypi$EXT" --version)');
  });

  it("uploads all runtime reports even after a failing probe", () => {
    expect(workflow).toContain("continue-on-error: true");
    expect(workflow).toContain("natives-node.json");
    expect(workflow).toContain("natives-bun.json");
    expect(workflow).toContain("natives-compiled.json");
    expect(workflow).toContain("if: always()");
  });
});
