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

interface PackedPackage {
  readonly integrity: string;
  readonly files: readonly { readonly path: string }[];
}

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

function pack(): PackedPackage {
  const cache = mkdtempSync(join(tmpdir(), "sypi-slop-npm-"));
  temporaryRoots.push(cache);
  const stdout = execFileSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"],
    {
      cwd: PACKAGE_DIR,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: cache },
    },
  );
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || parsed.length !== 1)
    throw new Error("slop package did not pack once");
  return parsed[0] as PackedPackage;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-slop package", () => {
  it("ships its runtime and matches the immutable official catalog entry", () => {
    const archive = pack();
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "README.md",
      "board.ts",
      "config.ts",
      "frontend.ts",
      "index.ts",
      "package.json",
      "rules.ts",
      "rules/backend-smells.json",
      "rules/commit-tells.json",
      "rules/tropes.json",
      "scan.ts",
    ]);
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { extensions: Array<Record<string, unknown>> };
    const record = catalog.extensions.find((entry) => entry["name"] === "slop");
    expect(record).toMatchObject({
      extension: "@synthryn/sypi-slop",
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-slop@0.4.0",
        integrity: archive.integrity,
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "git on PATH" },
      ],
      official: true,
    });
    expect(existsSync(join(ROOT, "extensions", "sypi-slop"))).toBe(false);
  });

  it("loads from a copied package without repository-private imports", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-slop-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "slop");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@synthryn/sypi-coding-agent", "@synthryn/sypi-tui", "typebox"]) {
      linkDependency(root, dependency);
    }
    for (const source of [
      "board.ts",
      "config.ts",
      "frontend.ts",
      "index.ts",
      "rules.ts",
      "scan.ts",
    ]) {
      expect(readFileSync(join(copy, source), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
    const loaded = await import(`${pathToFileURL(join(copy, "index.ts")).href}?copy=${Date.now()}`);
    const tools: string[] = [];
    const commands: string[] = [];
    const api = {
      on: (): void => undefined,
      registerTool: (definition: { readonly name: string }): void => {
        tools.push(definition.name);
      },
      registerCommand: (name: string): void => {
        commands.push(name);
      },
    } as unknown as ExtensionAPI;
    (loaded.default as (host: ExtensionAPI) => void)(api);
    expect(tools).toEqual(["slop"]);
    expect(commands).toEqual(["slop"]);
  });
});
