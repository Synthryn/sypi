import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
const PACKAGE_RUNTIME_FILES = ["board.ts", "config.ts", "index.ts"];
const IMPORT_SPECIFIER = /\bfrom\s*["']([^"']+)["']/gu;
const REVIEW_ENTRYPOINT_IMPORTS = [
  "@synthryn/sypi-coding-agent/extension-api",
  "@synthryn/sypi-tui",
  "typebox",
] as const;

function manifestAt(path: URL): ExtensionManifest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("checkpoint: invalid package manifest");
  }
  return parsed as ExtensionManifest;
}

function packedRuntimeFiles(): readonly string[] {
  const cache = mkdtempSync(join(tmpdir(), "sypi-checkpoint-pack-"));
  try {
    const output = execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--cache", cache],
      { cwd: PACKAGE_DIR, encoding: "utf8" },
    );
    const parsed: unknown = JSON.parse(output);
    if (!Array.isArray(parsed) || parsed.length !== 1)
      throw new Error("checkpoint: invalid pack report");
    const report = parsed[0];
    if (report === null || typeof report !== "object" || !("files" in report)) {
      throw new Error("checkpoint: missing pack files");
    }
    const files = (report as PackReport).files;
    if (!Array.isArray(files) || files.some((file) => typeof file.path !== "string")) {
      throw new Error("checkpoint: invalid packed files");
    }
    return files
      .map((file) => file.path)
      .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

describe("sypi-checkpoint package artifact", () => {
  it("packs the complete runtime surface without a root absorption shim", () => {
    expect(packedRuntimeFiles()).toEqual([
      "README.md",
      "board.ts",
      "config.ts",
      "index.ts",
      "package.json",
    ]);
  });

  it("ships a self-contained optional entrypoint rather than a root compatibility path", () => {
    const packageManifest = manifestAt(new URL("package.json", import.meta.url));
    const rootManifest = manifestAt(
      new URL("../../../../extensions/package.json", import.meta.url),
    );

    expect(packageManifest.files).toEqual(["README.md", ...PACKAGE_RUNTIME_FILES]);
    expect(packageManifest.sypi?.extensions).toEqual(["index.ts"]);
    expect(rootManifest.sypi?.extensions).not.toContain("sypi-checkpoint/index.ts");
    expect(existsSync(new URL("../../../../core/checkpoint.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../../../../core/review.ts", import.meta.url))).toBe(false);

    for (const file of PACKAGE_RUNTIME_FILES) {
      const imports = [
        ...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(IMPORT_SPECIFIER),
      ].map((match) => match[1]);
      expect(
        imports.some((specifier) => specifier?.startsWith("../") === true),
        file,
      ).toBe(false);
    }
  });

  it("keeps the packed review entrypoint on declared public package seams", () => {
    const packageManifest = manifestAt(new URL("package.json", import.meta.url));
    const entrypoint = readFileSync(new URL("index.ts", import.meta.url), "utf8");
    const imports = [...entrypoint.matchAll(IMPORT_SPECIFIER)].map((match) => match[1]);

    expect(imports).toContain("@synthryn/sypi-coding-agent/extension-api");
    expect(imports.filter((specifier) => specifier?.startsWith("@synthryn/") === true)).toEqual(
      REVIEW_ENTRYPOINT_IMPORTS.filter((specifier) => specifier.startsWith("@synthryn/")),
    );
    expect(imports.some((specifier) => specifier?.startsWith("../") === true)).toBe(false);
    expect(packageManifest.peerDependencies).toMatchObject({
      "@synthryn/sypi-coding-agent": "0.3.0",
      "@synthryn/sypi-tui": "0.3.0",
      typebox: "^1",
    });
  });
});
