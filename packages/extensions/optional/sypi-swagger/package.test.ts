import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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
const caches: string[] = [];

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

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
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { extensions: Array<Record<string, unknown>> };
    expect(
      catalog.extensions.find((entry) => entry["extension"] === "@synthryn/sypi-swagger"),
    ).toMatchObject({
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-swagger@0.4.0",
        integrity: archive.integrity,
      },
      extensionApi: ">=0.3 <0.4",
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
    });
  });

  it("loads from a copied package and is absent from the root extension loader", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-swagger-copy-"));
    caches.push(root);
    const copy = join(root, "swagger");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@scalar/openapi-parser", "@synthryn/sypi-coding-agent", "typebox"])
      linkDependency(root, dependency);

    const rootManifest = JSON.parse(
      readFileSync(join(ROOT, "extensions/package.json"), "utf8"),
    ) as { sypi?: { extensions?: readonly string[] } };
    expect(rootManifest.sypi?.extensions).not.toContain("sypi-swagger/index.ts");
    expect(existsSync(join(ROOT, "extensions/sypi-swagger"))).toBe(false);

    const loaded = await import(`${pathToFileURL(join(copy, "index.ts")).href}?copy=${Date.now()}`);
    const tools: string[] = [];
    const api = {
      registerTool: (definition: { readonly name: string }): void => {
        tools.push(definition.name);
      },
    } as unknown as ExtensionAPI;
    (loaded.default as (host: ExtensionAPI) => void)(api);
    expect(tools).toEqual(["swagger"]);
  });
});
