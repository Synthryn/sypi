import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface PackReport {
  readonly files: readonly { readonly path: string }[];
}

interface ExtensionManifest {
  readonly files?: unknown;
  readonly peerDependencies?: unknown;
  readonly sypi?: { readonly extensions?: unknown };
}

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const PACKAGE_RUNTIME_FILES = ["index.ts", "index.js"];
const IMPORT_SPECIFIER = /\bfrom\s*["']([^"']+)["']/gu;
const REVIEW_ENTRYPOINT_IMPORTS = [
  "@synthryn/sypi-coding-agent/extension-api",
  "@synthryn/sypi-tui",
  "typebox",
] as const;

function manifestAt(path: URL): ExtensionManifest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("sandbox: invalid package manifest");
  }
  return parsed as ExtensionManifest;
}

function packedRuntimeFiles(): readonly string[] {
  const cache = mkdtempSync(join(tmpdir(), "sypi-sandbox-pack-"));
  try {
    const output = execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--cache", cache],
      { cwd: PACKAGE_DIR, encoding: "utf8" },
    );
    const parsed: unknown = JSON.parse(output);
    if (!Array.isArray(parsed) || parsed.length !== 1)
      throw new Error("sandbox: invalid pack report");
    const report = parsed[0];
    if (report === null || typeof report !== "object" || !("files" in report)) {
      throw new Error("sandbox: missing pack files");
    }
    const files = (report as PackReport).files;
    if (!Array.isArray(files) || files.some((file) => typeof file.path !== "string")) {
      throw new Error("sandbox: invalid packed files");
    }
    return files
      .map((file) => file.path)
      .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

describe("sypi-sandbox package artifact", () => {
  it("packs the complete runtime surface without a root absorption shim", () => {
    expect(packedRuntimeFiles()).toEqual([
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES",
      "index.js",
      "index.ts",
      "package.json",
    ]);
  });

  it("ships a self-contained optional entrypoint on declared public package seams", () => {
    const packageManifest = manifestAt(new URL("package.json", import.meta.url));
    const entrypoint = readFileSync(new URL("index.ts", import.meta.url), "utf8");
    const imports = [...entrypoint.matchAll(IMPORT_SPECIFIER)].map((match) => match[1]);

    expect(packageManifest.files).toEqual([
      "README.md",
      "THIRD-PARTY-NOTICES",
      ...PACKAGE_RUNTIME_FILES,
    ]);
    expect(packageManifest.sypi?.extensions).toEqual(["index.js"]);
    expect(imports).toContain("@synthryn/sypi-coding-agent/extension-api");
    for (const specifier of imports.filter((value) => value?.startsWith("@synthryn/") === true)) {
      expect(REVIEW_ENTRYPOINT_IMPORTS, specifier).toContain(specifier);
    }
    expect(imports.some((specifier) => specifier?.startsWith("../") === true)).toBe(false);
    expect(packageManifest.peerDependencies).toMatchObject({
      "@synthryn/sypi-coding-agent": "0.4.0",
      "@synthryn/sypi-tui": "0.4.0",
      typebox: "^1",
    });
  });
});
