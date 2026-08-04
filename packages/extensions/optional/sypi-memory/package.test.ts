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
const PACKAGE_RUNTIME_FILES = [
  "board.ts",
  "capture.ts",
  "config.ts",
  "dream.ts",
  "embed.ts",
  "failures.ts",
  "index.ts",
  "natives.ts",
  "scan.ts",
  "score.ts",
  "store.ts",
  "wiring.ts",
];
const IMPORT_SPECIFIER = /\bfrom\s*["']([^"']+)["']/gu;
const ENTRYPOINT_IMPORTS = ["@synthryn/sypi-coding-agent/extension-api"] as const;
const ALLOWED_PEER_IMPORTS = new Set([
  "@synthryn/sypi-coding-agent/extension-api",
  "@synthryn/sypi-tui",
]);

function manifestAt(path: URL): ExtensionManifest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("memory: invalid package manifest");
  }
  return parsed as ExtensionManifest;
}

function packedRuntimeFiles(): readonly string[] {
  const cache = mkdtempSync(join(tmpdir(), "sypi-memory-pack-"));
  try {
    const output = execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--cache", cache],
      { cwd: PACKAGE_DIR, encoding: "utf8" },
    );
    const parsed: unknown = JSON.parse(output);
    if (!Array.isArray(parsed) || parsed.length !== 1)
      throw new Error("memory: invalid pack report");
    const report = parsed[0];
    if (report === null || typeof report !== "object" || !("files" in report)) {
      throw new Error("memory: missing pack files");
    }
    const files = (report as PackReport).files;
    if (!Array.isArray(files) || files.some((file) => typeof file.path !== "string")) {
      throw new Error("memory: invalid packed files");
    }
    return files
      .map((file) => file.path)
      .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

function importsOf(file: string): readonly string[] {
  return [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(IMPORT_SPECIFIER)].map(
    (match) => match[1],
  );
}

describe("sypi-memory package artifact", () => {
  it("packs the complete runtime surface without a root absorption shim", () => {
    expect(packedRuntimeFiles()).toEqual(
      ["README.md", ...PACKAGE_RUNTIME_FILES, "package.json"].toSorted(),
    );
  });

  it("ships a self-contained optional entrypoint rather than a root compatibility path", () => {
    const packageManifest = manifestAt(new URL("package.json", import.meta.url));

    expect(packageManifest.files).toEqual(["README.md", ...PACKAGE_RUNTIME_FILES]);
    expect(packageManifest.sypi?.extensions).toEqual(["index.ts"]);

    for (const file of PACKAGE_RUNTIME_FILES) {
      expect(
        importsOf(file).some((specifier) => specifier?.startsWith("../") === true),
        file,
      ).toBe(false);
      expect(
        importsOf(file).some((specifier) => specifier?.startsWith("../../") === true),
        file,
      ).toBe(false);
    }
  });

  it("keeps every runtime file on declared public package seams", () => {
    const packageManifest = manifestAt(new URL("package.json", import.meta.url));
    const entrypointImports = importsOf("index.ts");

    // The entrypoint imports the extension-api surface; it never touches sypi-tui.
    expect(entrypointImports).toContain("@synthryn/sypi-coding-agent/extension-api");
    expect(
      [...new Set(entrypointImports)].filter(
        (specifier) => specifier?.startsWith("@synthryn/") === true,
      ),
    ).toEqual(ENTRYPOINT_IMPORTS);
    // No runtime file deep-imports the root barrel or any other @synthryn module.
    for (const file of PACKAGE_RUNTIME_FILES) {
      for (const specifier of importsOf(file)) {
        if (specifier?.startsWith("@synthryn/") !== true) continue;
        expect(ALLOWED_PEER_IMPORTS.has(specifier), `${file} imports ${specifier}`).toBe(true);
      }
    }
    expect(packageManifest.peerDependencies).toMatchObject({
      "@synthryn/sypi-coding-agent": "0.3.0",
      "@synthryn/sypi-tui": "0.3.0",
      typebox: "^1",
    });
  });
});
