import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const RUNTIME_FILES = ["config.ts", "index.ts"] as const;
const caches: string[] = [];

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

describe("sypi-sessions package", () => {
  it("ships only the auto-naming runtime behind the public SDK", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-sessions-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1) {
      throw new Error("sessions package did not pack once");
    }
    const archive = packed[0] as {
      readonly files: readonly { readonly path: string }[];
    };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "config.js",
      "config.ts",
      "index.js",
      "index.ts",
      "package.json",
    ]);
    for (const file of RUNTIME_FILES) {
      const source = readFileSync(join(PACKAGE_DIR, file), "utf8");
      expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
      expect(source).not.toContain('from "@synthryn/sypi-coding-agent"');
    }
  });

  it("keeps the frozen legacy copy that still ships /history in the kit", () => {
    // The split retires /history from the package (the product has the native
    // session selector); extensions/sypi-sessions stays frozen so the kit keeps
    // /history working until 3.5.
    const legacy = join(ROOT, "extensions", "sypi-sessions");
    expect(existsSync(legacy)).toBe(true);
    expect(readdirSync(legacy).toSorted()).toEqual([
      "README.md",
      "config.ts",
      "index.ts",
      "test.ts",
    ]);
  });
});
