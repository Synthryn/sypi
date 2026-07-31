/**
 * Attribution files (L1). The inherited tree's copyright notice must exist in
 * both attribution files verbatim, stay a separate grant from this project's
 * own, and be listed for publication — so it cannot be silently dropped.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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

describe("attribution files", () => {
  it("carries the inherited notice verbatim in LICENSE", () => {
    expect(read("LICENSE")).toContain(INHERITED_NOTICE);
  });

  it("carries the inherited notice verbatim in the third-party notice file", () => {
    expect(read("THIRD-PARTY-NOTICES")).toContain(INHERITED_NOTICE);
  });

  it("keeps the published package's copy byte-identical to the root notice", () => {
    // npm's `files` list cannot reach above the package root, so the package
    // carries its own copy; identical bytes keep the two from drifting.
    expect(read("packages/coding-agent/THIRD-PARTY-NOTICES")).toBe(read("THIRD-PARTY-NOTICES"));
  });

  it("keeps the two grants separate, not merged into one notice", () => {
    // Both grants are MIT, but they carry different copyright holders; a
    // deduplicated LICENSE would drop one holder's notice and breach it.
    const license = read("LICENSE");
    expect(license).toContain("Copyright (c) 2025 Mario Zechner");
    expect(license).toContain("Copyright (c) 2026 Synthryn");
  });

  it("lists the notice file for publication in both manifests", () => {
    expect(publishedFiles("package.json")).toContain("THIRD-PARTY-NOTICES");
    expect(publishedFiles("packages/coding-agent/package.json")).toContain("THIRD-PARTY-NOTICES");
  });

  it("uses the SyPi identity in published package metadata", () => {
    const manifests = [
      "packages/agent/package.json",
      "packages/ai/package.json",
      "packages/coding-agent/package.json",
      "packages/server/package.json",
      "packages/storage/sqlite-node/package.json",
      "packages/tui/package.json",
    ];
    for (const manifest of manifests) {
      expect(author(manifest)).toBe("Synthryn");
      expect(repositoryUrl(manifest)).toBe("git+https://github.com/jardo5/sypi.git");
    }
  });
});
