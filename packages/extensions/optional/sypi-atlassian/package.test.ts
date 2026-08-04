import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const RUNTIME_FILES = [
  "api.ts",
  "auth.ts",
  "board.ts",
  "index.ts",
  "json.ts",
  "mcp.ts",
  "operations.ts",
  "render.ts",
  "state.ts",
] as const;
const caches: string[] = [];

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

describe("sypi-atlassian package", () => {
  it("ships one public-SDK runtime with immutable catalog ownership", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-atlassian-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1) {
      throw new Error("atlassian package did not pack once");
    }
    const archive = packed[0] as {
      readonly integrity: string;
      readonly files: readonly { readonly path: string }[];
    };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "api.ts",
      "auth.ts",
      "board.ts",
      "index.ts",
      "json.ts",
      "mcp.ts",
      "operations.ts",
      "package.json",
      "render.ts",
      "state.ts",
    ]);
    for (const file of RUNTIME_FILES) {
      const source = readFileSync(join(PACKAGE_DIR, file), "utf8");
      expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
      expect(source).not.toContain('from "@synthryn/sypi-coding-agent"');
    }
    expect(existsSync(join(ROOT, "extensions", "sypi-atlassian"))).toBe(false);

    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { readonly extensions: readonly Record<string, unknown>[] };
    expect(
      catalog.extensions.find((entry) => entry["extension"] === "@synthryn/sypi-atlassian"),
    ).toMatchObject({
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-atlassian@0.4.0",
        integrity: archive.integrity,
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "external-account", name: "Atlassian account" },
      ],
      official: true,
    });
  });
});
