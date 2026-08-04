import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const caches: string[] = [];

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

describe("sypi-plumber package", () => {
  it("ships the standalone runtime without a root carrier", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-plumber-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("plumber package did not pack once");
    const archive = packed[0] as { files: Array<{ path: string }> };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "engine.ts",
      "index.ts",
      "ingest.ts",
      "package.json",
      "sql.ts",
      "store.ts",
      "types.ts",
    ]);
    for (const source of ["engine.ts", "index.ts", "ingest.ts", "sql.ts", "store.ts", "types.ts"])
      expect(readFileSync(join(PACKAGE_DIR, source), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    expect(readFileSync(join(PACKAGE_DIR, "index.ts"), "utf8")).not.toContain(
      'from "@synthryn/sypi-coding-agent"',
    );
    expect(existsSync(join(ROOT, "extensions", "sypi-plumber"))).toBe(false);
  });
});
