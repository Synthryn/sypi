import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const caches: string[] = [];

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

describe("sypi-swagger package artifact", () => {
  it("ships only independent public runtime with its immutable catalog entry", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-swagger-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("swagger package did not pack once");
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "cache.ts",
      "config.ts",
      "discovery.ts",
      "index.ts",
      "package.json",
      "parser.ts",
      "query.ts",
    ]);
    const sourceFiles = readdirSync(PACKAGE_DIR).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
    );
    for (const file of sourceFiles) {
      const source = readFileSync(join(PACKAGE_DIR, file), "utf8");
      expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
      expect(source).not.toContain('from "@synthryn/sypi-coding-agent"');
    }
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "extensions/sypi-ext/index.json"), "utf8"),
    ) as { extensions: Array<Record<string, unknown>> };
    expect(
      catalog.extensions.find((entry) => entry["extension"] === "@synthryn/sypi-swagger"),
    ).toMatchObject({
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-swagger@0.3.0",
        integrity: archive.integrity,
      },
      extensionApi: ">=0.2 <0.3",
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
  });
});
