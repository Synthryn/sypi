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
const temporaryRoots: string[] = [];

interface PackedPackage {
  readonly files: readonly { readonly path: string }[];
}

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

function pack(): PackedPackage {
  const cache = mkdtempSync(join(tmpdir(), "sypi-refine-npm-"));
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
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    throw new Error("sypi-refine package did not pack once");
  }
  return parsed[0] as PackedPackage;
}

function recordingHost(): {
  readonly api: ExtensionAPI;
  readonly calls: Array<readonly [string, unknown[]]>;
} {
  const calls: Array<readonly [string, unknown[]]> = [];
  const api = new Proxy({} as object, {
    get: (_target, prop: string | symbol): unknown => {
      if (typeof prop === "symbol") return undefined;
      if (prop === "readRegistrationScopedSettings") return (): undefined => undefined;
      return (...args: unknown[]): undefined => {
        calls.push([prop, args]);
        return undefined;
      };
    },
  }) as unknown as ExtensionAPI;
  return { api, calls };
}

function registeredNames(
  calls: ReadonlyArray<readonly [string, unknown[]]>,
  method: string,
): readonly string[] {
  return calls.filter(([name]) => name === method).map(([, args]) => args[0] as string);
}

function registeredIds(
  calls: ReadonlyArray<readonly [string, unknown[]]>,
  method: string,
): readonly string[] {
  return calls
    .filter(([name]) => name === method)
    .flatMap(([, args]) => {
      const value = args[0];
      if (typeof value !== "object" || value === null || !("id" in value)) return [];
      const id = value.id;
      return typeof id === "string" ? [id] : [];
    });
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-refine package", () => {
  it("packs only the compiled runtime and matches its official catalog record", () => {
    const archive = pack();
    const runtimeFiles = readdirSync(join(PACKAGE_DIR, "runtime"))
      .filter((path) => path.endsWith(".js"))
      .map((path) => `runtime/${path}`)
      .toSorted();
    expect(runtimeFiles).toEqual(
      readdirSync(join(PACKAGE_DIR, "src"))
        .filter((path) => path.endsWith(".ts"))
        .map((path) => `runtime/${path.replace(/\.ts$/u, ".js")}`)
        .toSorted(),
    );
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES",
      "package.json",
      ...runtimeFiles,
    ]);
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { readonly extensions: readonly Record<string, unknown>[] };
    const record = catalog.extensions.find((entry) => entry["name"] === "refine");
    expect(record).toMatchObject({
      extension: "@synthryn/sypi-refine",
      extensionApi: ">=0.5 <0.6",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-refine@0.5.0",
        integrity: expect.stringMatching(/^sha512-[A-Za-z0-9+/]+=*$/u) as unknown as string,
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
      official: true,
      tokenCost: 0,
    });
    expect(existsSync(join(ROOT, "extensions", "sypi-refine"))).toBe(false);
  });

  it("loads from a copied package without repository-private imports", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-refine-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "refine");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of [
      "@synthryn/sypi-ai",
      "@synthryn/sypi-coding-agent",
      "@synthryn/sypi-tui",
    ]) {
      linkDependency(root, dependency);
    }
    for (const path of readdirSync(join(copy, "src")).filter((entry) => entry.endsWith(".ts"))) {
      expect(readFileSync(join(copy, "src", path), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
    const { api, calls } = recordingHost();
    const loaded = await import(
      `${pathToFileURL(join(copy, "runtime", "index.js")).href}?copy=refine-package-test`
    );
    const register = loaded.default as (host: ExtensionAPI) => void;
    register(api);
    expect(registeredNames(calls, "registerCommand")).toEqual(["refine"]);
    expect(registeredIds(calls, "registerSettingsRoute")).toEqual(["extension-refine-model"]);
    expect(registeredNames(calls, "registerTool")).toEqual([]);
    expect(registeredNames(calls, "on")).toEqual(["input"]);
  });
});
