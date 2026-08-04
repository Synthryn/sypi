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

describe("sypi-goal package", () => {
  it("ships public files and matches immutable consent catalog record", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-goal-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("goal package did not pack once");
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    const catalog: unknown = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    );
    const record = (catalog as { extensions: unknown[] }).extensions.find(
      (entry): entry is { extension: string; source: unknown; requirements: unknown } =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { extension?: unknown }).extension === "@synthryn/sypi-goal",
    );
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "index.d.ts",
      "index.js",
      "package.json",
    ]);
    expect(record?.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-goal@0.3.0",
      integrity:
        "sha512-MUaZGPFYGGtWviH3JMq10ZO3GoB+kWY3h69lf+dt8ZOD8nYF1U6dd5Vca4sylPA8e0uT9CbCf7V0CK+YXf3UYw==",
    });
    expect(record?.requirements).toEqual([{ kind: "system-tool", name: "npm" }]);
    const source = readFileSync(join(PACKAGE_DIR, "index.js"), "utf8");
    expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
    expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
    expect(source).not.toMatch(/from "@synthryn\/sypi-coding-agent"/u);
    expect(source).not.toContain("../../");
    expect(existsSync(join(ROOT, "extensions/sypi-goal"))).toBe(false);
  });
});
