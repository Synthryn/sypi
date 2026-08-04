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

describe("sypi-context package", () => {
  it("ships only its public runtime files", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-context-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1) {
      throw new Error("context package did not pack once");
    }
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "composition.ts",
      "index.ts",
      "measure.ts",
      "package.json",
      "report.ts",
      "routing.ts",
      "savings.ts",
      "usage.ts",
      "view.ts",
    ]);
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { extensions: Array<Record<string, unknown>> };
    expect(catalog.extensions.find((entry) => entry["name"] === "context")).toMatchObject({
      extension: "@synthryn/sypi-context",
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-context@0.4.0",
        integrity: archive.integrity,
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
    for (const runtime of ["index.ts", "view.ts"]) {
      const source = readFileSync(join(PACKAGE_DIR, runtime), "utf8");
      expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
      expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
      expect(source).not.toMatch(/from "@synthryn\/sypi-coding-agent"/u);
    }
    expect(existsSync(join(ROOT, "extensions/sypi-context"))).toBe(false);
  });
});
