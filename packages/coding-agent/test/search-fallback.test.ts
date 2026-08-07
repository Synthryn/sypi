import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fallbackGlob, fallbackGrep } from "../src/core/tools/search-fallback.ts";

let root: string;

function write(relativePath: string, content: string): void {
  const absolute = join(root, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "search-fallback-"));
  write("src/alpha.ts", "const alpha = 1;\nexport { alpha };\n");
  write("src/nested/beta.ts", "const beta = 2;\nconst ALPHA = 3;\n");
  write("src/nested/beta.spec.ts", "describe('beta', () => {});\n");
  write("README.md", "alpha lives in src\n");
  write("build/generated.ts", "const generated = 0;\n");
  write(".hidden.ts", "const hidden = 1;\n");
  write(".gitignore", "build/\n");
  write(".git/config", "[core]\n");
  writeFileSync(
    join(root, "logo.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x61, 0x6c, 0x70, 0x68, 0x61]),
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function relative(absolutePaths: string[]): string[] {
  return absolutePaths
    .map((p) =>
      p
        .slice(root.length + 1)
        .split("\\")
        .join("/"),
    )
    .toSorted();
}

describe("fallbackGlob", () => {
  it("matches a bare pattern against the basename", async () => {
    expect(relative(await fallbackGlob("*.ts", root, 100))).toEqual([
      ".hidden.ts",
      "src/alpha.ts",
      "src/nested/beta.spec.ts",
      "src/nested/beta.ts",
    ]);
  });

  it("matches a pattern containing a separator against the relative path", async () => {
    expect(relative(await fallbackGlob("src/**/*.spec.ts", root, 100))).toEqual([
      "src/nested/beta.spec.ts",
    ]);
  });

  it("honours .gitignore and never descends .git", async () => {
    const found = relative(await fallbackGlob("*", root, 100));
    expect(found).not.toContain("build");
    expect(found).not.toContain("build/generated.ts");
    expect(found.some((p) => p.startsWith(".git/"))).toBe(false);
  });

  it("stops at the limit", async () => {
    expect(await fallbackGlob("*.ts", root, 2)).toHaveLength(2);
  });

  it("returns nothing when the pattern matches nothing", async () => {
    expect(await fallbackGlob("*.rs", root, 100)).toEqual([]);
  });
});

describe("fallbackGrep", () => {
  it("finds matches with line numbers and text", async () => {
    const matches = await fallbackGrep({ pattern: "const alpha", root, limit: 100 });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.lineNumber).toBe(1);
    expect(matches[0]?.lineText).toBe("const alpha = 1;");
  });

  it("is case sensitive unless asked otherwise", async () => {
    expect(await fallbackGrep({ pattern: "ALPHA", root, limit: 100 })).toHaveLength(1);
    const insensitive = await fallbackGrep({
      pattern: "ALPHA",
      root,
      ignoreCase: true,
      limit: 100,
    });
    expect(insensitive.length).toBeGreaterThan(1);
  });

  it("treats the pattern literally when asked", async () => {
    expect(await fallbackGrep({ pattern: "alpha.", root, literal: true, limit: 100 })).toEqual([]);
  });

  it("filters by glob", async () => {
    const matches = await fallbackGrep({
      pattern: "alpha",
      root,
      glob: "*.md",
      limit: 100,
      ignoreCase: true,
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.filePath.endsWith("README.md")).toBe(true);
  });

  it("skips binary files and ignored directories", async () => {
    const matches = await fallbackGrep({
      pattern: "alpha|generated",
      root,
      limit: 100,
      ignoreCase: true,
    });
    expect(matches.some((m) => m.filePath.endsWith(".png"))).toBe(false);
    expect(matches.some((m) => m.filePath.includes("build"))).toBe(false);
  });

  it("stops at the limit", async () => {
    expect(await fallbackGrep({ pattern: "a", root, limit: 2, ignoreCase: true })).toHaveLength(2);
  });

  it("searches a single file when the root is not a directory", async () => {
    const matches = await fallbackGrep({
      pattern: "alpha",
      root: join(root, "README.md"),
      limit: 100,
    });
    expect(matches).toHaveLength(1);
  });
});
