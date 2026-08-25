import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const temporaryRoots: string[] = [];

/**
 * Runtime modules: source plus adjacent compiled .js/.d.ts, no tests. `fixtures`
 * is deliberately absent — the calibration corpus is imported only by this
 * package's tests and the calibration tool, so it stays out of the tarball.
 */
const RUNTIME_MODULES = [
  "attribution",
  "board",
  "breakpoints",
  "budget",
  "cachestate",
  "config",
  "drift",
  "index",
  "invalidation",
  "sources",
  "settings",
] as const;

const PACKED_FILES = [
  "LICENSE",
  "README.md",
  "THIRD-PARTY-NOTICES",
  "package.json",
  ...RUNTIME_MODULES.flatMap((module) => [`${module}.ts`, `${module}.js`]),
].toSorted();

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

function stubApi(): { api: ExtensionAPI; commands: string[] } {
  const commands: string[] = [];
  const api = {
    registerCommand: (name: string): void => {
      commands.push(name);
    },
    on: (): void => undefined,
  } as unknown as ExtensionAPI;
  return { api, commands };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-budget package", () => {
  it("packs source plus adjacent compiled outputs and no test files", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-budget-npm-"));
    temporaryRoots.push(cache);
    const packed: unknown = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    );
    if (!Array.isArray(packed) || packed.length !== 1)
      throw new Error("budget package did not pack once");
    const archive = packed[0] as { files: Array<{ path: string }> };
    expect(archive.files.map((file) => file.path).toSorted()).toEqual(PACKED_FILES);
    expect(existsSync(join(ROOT, "extensions", "sypi-budget"))).toBe(false);
  });

  it("keeps the compiled entrypoint on declared public seams", () => {
    const source = readFileSync(join(PACKAGE_DIR, "index.js"), "utf8");
    expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
    expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
    expect(source).not.toMatch(/from "@synthryn\/sypi-coding-agent"/u);
  });

  it("loads the compiled entry from a copied package", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-budget-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "budget");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of [
      "@synthryn/sypi-ai",
      "@synthryn/sypi-coding-agent",
      "@synthryn/sypi-tui",
      "typebox",
    ])
      linkDependency(root, dependency);
    const loaded = await import(`${pathToFileURL(join(copy, "index.js")).href}?copy=${Date.now()}`);
    const { api, commands } = stubApi();
    (loaded.default as (host: ExtensionAPI) => void)(api);
    expect(commands).toContain("budget");
  });
});
