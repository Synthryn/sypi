import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const caches: string[] = [];

afterEach((): void => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

describe("sypi-budget package", () => {
  it("ships the independent runtime and matches its official catalog entry", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-budget-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("budget package did not pack once");
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    const catalog: unknown = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    );
    const entries = (catalog as { extensions?: unknown }).extensions;
    if (!Array.isArray(entries)) throw new Error("extension catalog has no entries array");
    const record = entries.find(
      (entry): entry is { extension: string; source: unknown; official: unknown } =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { extension?: unknown }).extension === "@synthryn/sypi-budget",
    );
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "attribution.ts",
      "board.ts",
      "breakpoints.ts",
      "budget.ts",
      "cachestate.ts",
      "config.ts",
      "drift.ts",
      "fixtures.ts",
      "index.ts",
      "invalidation.ts",
      "package.json",
      "sources.ts",
    ]);
    expect(record?.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-budget@0.4.0",
      integrity: archive.integrity,
    });
    expect(record?.official).toBe(true);
    for (const source of archive.files
      .map((file) => file.path)
      .filter((path) => path.endsWith(".ts"))) {
      expect(readFileSync(join(PACKAGE_DIR, source), "utf8")).not.toMatch(
        /from\s+["'](?:\.\.\/)+core\//u,
      );
    }
    expect(existsSync(join(ROOT, "extensions", "sypi-budget"))).toBe(false);
  });
});
