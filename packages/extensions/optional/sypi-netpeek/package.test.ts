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

describe("sypi-netpeek package", () => {
  it("ships only its public runtime and matches its immutable catalog record", () => {
    expect(existsSync(join(ROOT, "extensions/sypi-netpeek"))).toBe(false);
    const cache = mkdtempSync(join(tmpdir(), "sypi-netpeek-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1) {
      throw new Error("netpeek package did not pack once");
    }
    const archive = packed[0] as { integrity: string; files: Array<{ path: string }> };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "browsers.ts",
      "capture.ts",
      "cdp.ts",
      "config.ts",
      "har.ts",
      "index.ts",
      "package.json",
      "redact.ts",
    ]);
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { extensions: Array<Record<string, unknown>> };
    expect(
      catalog.extensions.find((entry) => entry["extension"] === "@synthryn/sypi-netpeek"),
    ).toMatchObject({
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-netpeek@0.4.0",
        integrity: archive.integrity,
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
  });
});
