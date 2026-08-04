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

describe("sypi-view package", () => {
  it("ships public runtime and matches immutable official catalog record", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-view-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("view package did not pack once");
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "index.ts",
      "package.json",
    ]);
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { extensions: Array<Record<string, unknown>> };
    expect(
      catalog.extensions.find((entry) => entry["extension"] === "@synthryn/sypi-view"),
    ).toMatchObject({
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-view@0.4.0",
        integrity: archive.integrity,
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    const source = readFileSync(join(PACKAGE_DIR, "index.ts"), "utf8");
    expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
    expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
    expect(source).not.toMatch(/from "@synthryn\/sypi-coding-agent"/u);
    expect(existsSync(join(ROOT, "extensions", "sypi-view"))).toBe(false);
  });
});
