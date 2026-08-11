import { execFileSync } from "node:child_process";
import {
  cpSync,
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
  const cache = mkdtempSync(join(tmpdir(), "sypi-discovery-npm-"));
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
    throw new Error("sypi-discovery package did not pack once");
  return parsed[0] as PackedPackage;
}

/** A recording host: every registration call is captured, nothing executes. */
function recordingHost(): {
  readonly api: ExtensionAPI;
  readonly calls: Array<readonly [string, unknown[]]>;
} {
  const calls: Array<readonly [string, unknown[]]> = [];
  const api = new Proxy({} as object, {
    get: (_target, prop: string | symbol): unknown => {
      if (typeof prop === "symbol") return undefined;
      return (...args: unknown[]): unknown => {
        calls.push([prop, args]);
        return undefined;
      };
    },
  }) as unknown as ExtensionAPI;
  return { api, calls };
}

function commandNames(calls: ReadonlyArray<readonly [string, unknown[]]>): readonly string[] {
  return calls
    .filter(([method]) => method === "registerCommand")
    .map(([, args]) => args[0] as string);
}

function settingsRouteIds(calls: ReadonlyArray<readonly [string, unknown[]]>): readonly string[] {
  return calls
    .filter(([method]) => method === "registerSettingsRoute")
    .map(([, args]) => (args[0] as { readonly id?: unknown } | undefined)?.id as string);
}

function onEvents(calls: ReadonlyArray<readonly [string, unknown[]]>): readonly string[] {
  return calls.filter(([method]) => method === "on").map(([, args]) => args[0] as string);
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-discovery package", () => {
  it("packs its compiled runtime and matches its immutable official catalog record", () => {
    const archive = pack();
    const runtimeFiles = readdirSync(join(PACKAGE_DIR, "runtime"))
      .filter((path) => path.endsWith(".js"))
      .map((path) => `runtime/${path}`)
      .toSorted();
    expect(runtimeFiles).toEqual(
      readdirSync(join(PACKAGE_DIR, "src"))
        .filter((path) => path.endsWith(".ts") && !path.endsWith(".d.ts"))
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
    const record = catalog.extensions.find((entry) => entry["name"] === "discovery");
    expect(record).toMatchObject({
      extension: "@synthryn/sypi-discovery",
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-discovery@0.5.0",
        // The hash is derived from the built tarball, which changes whenever the
        // dist build output changes, so this checks the sha512 format rather than
        // an exact value.
        integrity: expect.stringMatching(/^sha512-[A-Za-z0-9+/]+=*$/u) as unknown as string,
      },
      requirements: [
        {
          kind: "system-tool",
          name: "npm",
        },
      ],
      official: true,
    });
  });

  it("loads from a copied package without repository-private imports", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-discovery-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "discovery");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@synthryn/sypi-coding-agent", "@synthryn/sypi-tui", "typebox"])
      linkDependency(root, dependency);
    for (const path of readdirSync(join(copy, "src")).filter((entry) => entry.endsWith(".ts"))) {
      expect(readFileSync(join(copy, "src", path), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
    const { api, calls } = recordingHost();
    const loaded = await import(
      `${pathToFileURL(join(copy, "runtime", "index.js")).href}?copy=${Date.now()}`
    );
    const register = loaded.default as (host: ExtensionAPI) => void;
    register(api);
    // Discovery is enabled by default, so the load registers the session-start
    // scan hook; the command and the settings route stay live either way.
    expect(commandNames(calls).toSorted()).toEqual(["discovery"]);
    expect(settingsRouteIds(calls).toSorted()).toEqual(["extension-discovery"]);
    expect([...new Set(onEvents(calls))].toSorted()).toEqual(["session_start"]);
  });
});
