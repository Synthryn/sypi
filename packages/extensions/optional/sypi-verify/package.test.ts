import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { gunzipSync } from "node:zlib";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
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
      execFileSync(
        "npm",
        ["pack", "--json", "--ignore-scripts", "--offline", "--pack-destination", cache],
        {
          cwd: PACKAGE_DIR,
          encoding: "utf8",
          env: { ...process.env, npm_config_cache: join(cache, "npm-cache") },
        },
      ),
    ) as Array<{ filename: string; files: Array<{ path: string }> }>;
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as {
      extensions: Array<Record<string, unknown>>;
    };
    const record = catalog.extensions.find((entry) => entry["name"] === "verify");
    expect(packed).toHaveLength(1);
    const archive = packed[0];
    if (archive === undefined) throw new Error("verify package did not pack once");
    // The catalog pins the decompressed tar stream: identical on every
    // platform, unlike the gzip wrapper npm's own integrity hashes.
    const integrity = `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(cache, archive.filename))))
      .digest("base64")}`;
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
    expect(record).toMatchObject({
      extension: "@synthryn/sypi-verify",
      extensionApi: ">=0.3 <0.4",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-verify@0.5.0",
        integrity,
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
    for (const path of readdirSync(join(copy, "runtime"))) {
      expect(readFileSync(join(copy, "runtime", path), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
    const loaded = await import(
      `${pathToFileURL(join(copy, "runtime", "index.js")).href}?copy=${Date.now()}`
    );
    let handlers = 0;
    const api = {
      on: (): void => {
        handlers += 1;
      },
    } as unknown as ExtensionAPI;
    (loaded.default as (host: ExtensionAPI) => void)(api);
    expect(handlers).toBe(2);
    expect(existsSync(join(ROOT, "extensions", "sypi-verify"))).toBe(false);
  });
});
