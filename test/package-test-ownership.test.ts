import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PACKAGE_TESTS = {
  "test/core/paths.test.ts": "packages/coding-agent/test/core-paths.test.ts",
  "test/core/tui-component.test.ts": "packages/tui/test/vitest/core-tui-component.test.ts",
  "test/core/tui-layout.test.ts": "packages/tui/test/vitest/core-tui-layout.test.ts",
  "test/core/tui-segment.test.ts": "packages/tui/test/vitest/core-tui-segment.test.ts",
  "test/core/tui-span.test.ts": "packages/tui/test/vitest/core-tui-span.test.ts",
  "test/core/tui-table.test.ts": "packages/tui/test/vitest/core-tui-table.test.ts",
} as const;

const CROSS_PACKAGE_TESTS = [
  "test/boundaries.test.ts",
  "test/package-test-ownership.test.ts",
  "test/root-dependency-owners.test.ts",
] as const;

describe("package test ownership", () => {
  it.each(Object.entries(PACKAGE_TESTS))(
    "keeps %s under its package-owned runner at %s",
    (rootPath, packagePath) => {
      expect(existsSync(join(ROOT, rootPath)), `${rootPath} belongs to ${packagePath}`).toBe(false);
      expect(existsSync(join(ROOT, packagePath)), `${packagePath} must own ${rootPath}`).toBe(true);
    },
  );

  it.each(CROSS_PACKAGE_TESTS)("keeps %s in root cross-package suite", (path) => {
    expect(existsSync(join(ROOT, path)), `${path} verifies workspace boundaries`).toBe(true);
  });
});
