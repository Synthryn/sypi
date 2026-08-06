import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readPackageGatePolicy } from "./package-gate-policy.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const temporary: string[] = [];

afterEach(() => {
  while (temporary.length > 0) {
    const dir = temporary.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function policyRoot(lintIgnores: readonly string[], formatIgnores: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "gate-policy-"));
  temporary.push(root);
  mkdirSync(join(root, "packages"));
  writeFileSync(join(root, "packages", "UPSTREAM.md"), "| `packages/ai` | gate-covered | test |\n");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      workspaces: [
        "packages/*",
        "packages/extensions/core/*",
        "packages/extensions/optional/*",
        "packages/storage/*",
      ],
    }),
  );
  writeFileSync(
    join(root, ".oxlintrc.json"),
    JSON.stringify({ ignorePatterns: lintIgnores }, null, 2),
  );
  writeFileSync(
    join(root, ".oxfmtrc.json"),
    JSON.stringify({ ignorePatterns: formatIgnores }, null, 2),
  );
  return root;
}

describe("package gate policy", () => {
  it("keeps every package gate-covered with no lint or format exclusions", () => {
    expect(readPackageGatePolicy(ROOT)).toEqual({
      covered: [
        "packages/agent",
        "packages/ai",
        "packages/coding-agent",
        "packages/extensions",
        "packages/server",
        "packages/storage",
        "packages/theme-pack-ember",
        "packages/tui",
      ],
    });
  });

  it("refuses a package the policy table still marks permanently excluded", () => {
    const root = policyRoot([], []);
    writeFileSync(
      join(root, "packages", "UPSTREAM.md"),
      "| `packages/ai` | gate-covered | test |\n| `packages/agent` | permanently excluded | test |\n",
    );
    expect(() => readPackageGatePolicy(root)).toThrow("permanently excluded");
  });

  it("allows commented sub-path exceptions below a package root", () => {
    const root = policyRoot(
      ["packages/extensions/optional/*/runtime", "packages/storage/sqlite-node/scripts/**"],
      [
        "packages/ai/src/providers/data",
        "packages/coding-agent/src/core/export-html/template.html",
      ],
    );
    expect(readPackageGatePolicy(root).covered).toEqual(["packages/ai"]);
  });

  it.each([
    "packages",
    "packages/ai",
    "packages/extensions/optional/*",
    // A workspace-derived package root and the tier directory above it are
    // both roots: ignoring either blankets gate coverage the policy claims.
    "packages/storage/sqlite-node",
    "packages/extensions/core",
  ])("refuses the package-root ignore %s", (pattern) => {
    const root = policyRoot([pattern], []);
    expect(() => readPackageGatePolicy(root)).toThrow("package root");
  });
});
