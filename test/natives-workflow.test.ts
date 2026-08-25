import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const workflow = readFileSync(join(ROOT, ".github/workflows/natives.yml"), "utf8");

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
    const artifact = workflow.indexOf("run host artifact from an empty install directory");
    const reports = workflow.indexOf("report per runtime");

    expect(reports).toBeGreaterThan(artifact);
    expect(workflow).toContain("continue-on-error: true");
    expect(workflow).toContain("natives-node.json");
    expect(workflow).toContain("natives-bun.json");
    expect(workflow).toContain("natives-compiled.json");
    expect(workflow).toContain("npx tsx tooling/natives/probe.ts");
    expect(workflow).toContain("bun tooling/natives/probe.ts");
    expect(workflow).toContain(
      'bun build --compile --external=cpu-features "$GITHUB_WORKSPACE/tooling/natives/probe.ts"',
    );
    expect(workflow).toContain("if: always()");
  });

  it("keeps every release platform in the native host matrix", () => {
    expect(workflow).toContain('"ubuntu-latest","macos-latest","windows-latest"');
    expect(workflow).toContain("runs-on: ${{ matrix.os }}");
    expect(workflow).toContain('BUN_VERSION: "1.3.14"');
  });

  it("keeps the private-phase matrix manual, bounded, and fail-closed", () => {
    expect(workflow).toContain("default: false");
    expect(workflow).toContain("fail-fast: false");
    expect(workflow).toContain("timeout-minutes: 25");
    expect(workflow).toContain("- run: npm run acceptance:natives");
    expect(workflow).not.toContain(
      "continue-on-error: true\n        run: npm run acceptance:natives",
    );
  });
});
