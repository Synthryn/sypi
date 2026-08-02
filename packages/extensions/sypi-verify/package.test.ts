import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const temporaryRoots: string[] = [];

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-verify package", () => {
  it("packs its runtime and matches the immutable official catalog entry", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-verify-npm-"));
    temporaryRoots.push(cache);
    const packed = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: cache },
      }),
    ) as Array<{ integrity: string; files: Array<{ path: string }> }>;
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "extensions/sypi-ext/index.json"), "utf8"),
    ) as {
      extensions: Array<Record<string, unknown>>;
    };
    const record = catalog.extensions.find((entry) => entry["name"] === "verify");
    expect(packed).toHaveLength(1);
    const archive = packed[0];
    if (archive === undefined) throw new Error("verify package did not pack once");
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "index.js",
      "package.json",
    ]);
    expect(record).toMatchObject({
      extension: "@synthryn/sypi-verify",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-verify@0.3.0",
        integrity: archive.integrity,
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
  });

  it("loads from a copied package without repository-private imports", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-verify-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "verify");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@synthryn/sypi-coding-agent", "typebox"])
      linkDependency(root, dependency);
    const source = readFileSync(join(copy, "index.js"), "utf8");
    expect(source).not.toMatch(/(?:\.\.\/)+core\//u);
    const loaded = await import(`${pathToFileURL(join(copy, "index.js")).href}?copy=${Date.now()}`);
    const tools: string[] = [];
    const api = {
      on: (): void => undefined,
      registerTool: (definition: { readonly name: string }): void => {
        tools.push(definition.name);
      },
    } as unknown as ExtensionAPI;
    (loaded.default as (host: ExtensionAPI) => void)(api);
    expect(tools).toEqual(["verify"]);
  });
});
