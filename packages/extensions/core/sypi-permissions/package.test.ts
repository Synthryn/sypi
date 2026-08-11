import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const caches: string[] = [];

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

const SHIPPED_SOURCES = ["channel.ts", "config.ts", "guard.ts", "index.ts", "policy.ts"];

describe("sypi-permissions package", () => {
  it("ships the standalone approval-policy runtime with a clean pack layout", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-permissions-npm-"));
    caches.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("permissions package did not pack once");
    const archive = packed[0] as { files: Array<{ path: string }> };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES",
      "channel.js",
      "channel.ts",
      "config.js",
      "config.ts",
      "guard.js",
      "guard.ts",
      "index.js",
      "index.ts",
      "package.json",
      "policy.js",
      "policy.ts",
      "seeds.js",
      "seeds.ts",
    ]);
  });

  it("imports only the extension API, typebox, node, and in-package modules", () => {
    for (const source of SHIPPED_SOURCES) {
      const text = readFileSync(join(PACKAGE_DIR, source), "utf8");
      expect(text, source).not.toMatch(/(?:\.\.\/)+core\//u);
      expect(text, source).not.toMatch(
        /from "(?:\.\.\/|\.\/)(?!guard|channel|config|index|policy|seeds)/u,
      );
      expect(text, source).toMatch(
        source === "policy.ts"
          ? /from "\.\/(?:channel|config|guard)\.ts"/u
          : /from "@synthryn\/sypi-coding-agent"/u,
      );
    }
  });

  it("ships the seeds module as pure data with no runtime imports", () => {
    const text = readFileSync(join(PACKAGE_DIR, "seeds.ts"), "utf8");
    expect(text).not.toMatch(/\bimport\b/u);
    expect(text).not.toMatch(/\bexport\s+default\b/u);
  });
});
