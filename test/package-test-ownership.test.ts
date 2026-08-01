import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PACKAGE_TESTS = ["test/core/paths.test.ts", "test/core/tui-component.test.ts"] as const;

describe("package test ownership", () => {
  it.each(PACKAGE_TESTS)("keeps %s under its package-owned runner", (path) => {
    expect(existsSync(join(ROOT, path)), `${path} belongs to a package suite`).toBe(false);
  });
});
