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

describe("sypi-survey package", () => {
  it("ships the standalone survey runtime and matches its catalog record", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-survey-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("survey package did not pack once");
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    const catalog: unknown = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    );
    const record = (catalog as { extensions: unknown[] }).extensions.find(
      (entry): entry is { extension: string; source: unknown; requirements: unknown } =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { extension?: unknown }).extension === "@synthryn/sypi-survey",
    );
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "index.ts",
      "package.json",
      "render.ts",
      "store.ts",
      "survey.ts",
    ]);
    expect(record?.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-survey@0.3.0",
      integrity: archive.integrity,
    });
    expect(record?.requirements).toEqual([
      { kind: "system-tool", name: "npm" },
      { kind: "system-tool", name: "git on PATH" },
    ]);
    for (const source of ["index.ts", "render.ts", "store.ts", "survey.ts"]) {
      expect(readFileSync(join(PACKAGE_DIR, source), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
    expect(existsSync(join(ROOT, "extensions", "sypi-survey"))).toBe(false);
  });
});
