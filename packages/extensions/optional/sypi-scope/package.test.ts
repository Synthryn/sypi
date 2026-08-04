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

describe("sypi-scope package", () => {
  it("ships public files and matches its immutable catalog record", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-scope-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("scope package did not pack once");
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as {
      extensions: Array<{ extension?: string; source?: unknown; requirements?: unknown }>;
    };
    const record = catalog.extensions.find((entry) => entry.extension === "@synthryn/sypi-scope");
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "index.d.ts",
      "index.js",
      "package.json",
    ]);
    expect(record?.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-scope@0.4.0",
      integrity: archive.integrity,
    });
    expect(record?.requirements).toEqual([{ kind: "system-tool", name: "npm" }]);
    expect(readFileSync(join(PACKAGE_DIR, "index.js"), "utf8")).not.toContain("../../");
    expect(existsSync(join(ROOT, "extensions", "sypi-scope"))).toBe(false);
  });
});
