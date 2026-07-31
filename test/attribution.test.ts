/**
 * Attribution files (L1). The inherited tree's copyright notice must exist in
 * both attribution files verbatim, stay a separate grant from this project's
 * own, and be listed for publication — so it cannot be silently dropped.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The inherited notice, byte for byte. MIT makes carrying it a condition of distribution. */
const INHERITED_NOTICE = [
  "MIT License",
  "",
  "Copyright (c) 2025 Mario Zechner",
  "",
  "Permission is hereby granted, free of charge, to any person obtaining a copy",
  'of this software and associated documentation files (the "Software"), to deal',
  "in the Software without restriction, including without limitation the rights",
  "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell",
  "copies of the Software, and to permit persons to whom the Software is",
  "furnished to do so, subject to the following conditions:",
  "",
  "The above copyright notice and this permission notice shall be included in all",
  "copies or substantial portions of the Software.",
  "",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
  "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,",
  "FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE",
  "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER",
  "LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,",
  "OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE",
  "SOFTWARE.",
].join("\n");

function read(file: string): string {
  return readFileSync(join(ROOT, file), "utf8");
}

function publishedFiles(manifestPath: string): readonly string[] {
  const manifest: unknown = JSON.parse(read(manifestPath));
  if (manifest === null || typeof manifest !== "object" || !("files" in manifest)) return [];
  const files: unknown = manifest.files;
  return Array.isArray(files)
    ? files.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function author(manifestPath: string): string | undefined {
  const manifest: unknown = JSON.parse(read(manifestPath));
  if (manifest === null || typeof manifest !== "object" || !("author" in manifest))
    return undefined;
  return typeof manifest.author === "string" ? manifest.author : undefined;
}

function repositoryUrl(manifestPath: string): string | undefined {
  const manifest: unknown = JSON.parse(read(manifestPath));
  if (manifest === null || typeof manifest !== "object" || !("repository" in manifest))
    return undefined;
  const repository: unknown = manifest.repository;
  if (repository === null || typeof repository !== "object" || !("url" in repository))
    return undefined;
  return typeof repository.url === "string" ? repository.url : undefined;
}

function packedFiles(packagePath: string, cache: string): readonly string[] {
  const output = execFileSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--cache", cache],
    { cwd: join(ROOT, packagePath), encoding: "utf8" },
  );
  const result: unknown = JSON.parse(output);
  if (!Array.isArray(result) || result.length !== 1) {
    throw new Error(`pack: expected one result for ${packagePath}`);
  }
  const entry = result[0];
  if (entry === null || typeof entry !== "object" || !("files" in entry)) {
    throw new Error(`pack: missing files for ${packagePath}`);
  }
  const files = entry.files;
  if (!Array.isArray(files)) throw new Error(`pack: invalid files for ${packagePath}`);
  return files.flatMap((file) => {
    if (file === null || typeof file !== "object" || !("path" in file)) return [];
    return typeof file.path === "string" ? [file.path] : [];
  });
}

describe("attribution files", () => {
  const packCache = mkdtempSync(join(tmpdir(), "sypi-attribution-pack-"));
  const publishedPackages = [
    "packages/agent",
    "packages/ai",
    "packages/coding-agent",
    "packages/server",
    "packages/storage/sqlite-node",
    "packages/tui",
  ];

  afterAll(() => {
    rmSync(packCache, { recursive: true, force: true });
  });

  it("carries the inherited notice verbatim in LICENSE", () => {
    expect(read("LICENSE")).toContain(INHERITED_NOTICE);
  });

  it("carries the inherited notice verbatim in the third-party notice file", () => {
    expect(read("THIRD-PARTY-NOTICES")).toContain(INHERITED_NOTICE);
  });

  it("keeps every published package's attribution copies byte-identical", () => {
    for (const packagePath of publishedPackages) {
      // npm's `files` list cannot reach above the package root, so each package
      // carries its own copies; identical bytes keep the notices from drifting.
      expect(read(`${packagePath}/LICENSE`)).toBe(read("LICENSE"));
      expect(read(`${packagePath}/THIRD-PARTY-NOTICES`)).toBe(read("THIRD-PARTY-NOTICES"));
    }
  });

  it("keeps the two grants separate, not merged into one notice", () => {
    // Both grants are MIT, but they carry different copyright holders; a
    // deduplicated LICENSE would drop one holder's notice and breach it.
    const license = read("LICENSE");
    expect(license).toContain("Copyright (c) 2025 Mario Zechner");
    expect(license).toContain("Copyright (c) 2026 Synthryn");
  });

  it("lists the third-party notice file for publication in every manifest", () => {
    expect(publishedFiles("package.json")).toContain("THIRD-PARTY-NOTICES");
    for (const packagePath of publishedPackages) {
      expect(publishedFiles(`${packagePath}/package.json`)).toContain("THIRD-PARTY-NOTICES");
    }
  });

  it("includes both attribution files in every offline tarball preview", () => {
    for (const packagePath of publishedPackages) {
      const files = packedFiles(packagePath, packCache);
      expect(files).toContain("LICENSE");
      expect(files).toContain("THIRD-PARTY-NOTICES");
    }
  });

  it("ships an owned coding-agent README in its tarball preview", () => {
    const files = packedFiles("packages/coding-agent", packCache);
    const readme = read("packages/coding-agent/README.md");
    expect(files).toContain("README.md");
    expect(readme).toContain("# SyPi coding agent");
    expect(readme).toContain("~/.sypi");
    expect(readme).not.toContain("https://pi.dev");
    expect(readme).not.toContain("Pi is a minimal");
  });

  it("uses the SyPi identity in published package metadata", () => {
    for (const packagePath of publishedPackages) {
      const manifestPath = `${packagePath}/package.json`;
      expect(author(manifestPath)).toBe("Synthryn");
      expect(repositoryUrl(manifestPath)).toBe("git+https://github.com/jardo5/sypi.git");
    }
  });
});
