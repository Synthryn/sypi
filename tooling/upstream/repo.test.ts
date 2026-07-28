import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deriveSourceRepo } from "./repo.ts";

function manifest(url: string): string {
  return JSON.stringify({ repository: { type: "git", url } });
}

function writeManifest(root: string, relPath: string, url: string): void {
  const full = join(root, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, manifest(url));
}

describe("deriveSourceRepo", () => {
  let root: string;

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("derives owner/repo from a vendored manifest's repository.url", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    writeManifest(
      root,
      "packages/coding-agent/package.json",
      "git+https://github.com/earendil-works/pi.git",
    );
    expect(deriveSourceRepo(root)?.slug).toBe("earendil-works/pi");
  });

  it("agrees across every vendored manifest that names the same slug", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    writeManifest(
      root,
      "packages/coding-agent/package.json",
      "git+https://github.com/earendil-works/pi.git",
    );
    writeManifest(
      root,
      "packages/agent/package.json",
      "git+https://github.com/earendil-works/pi.git",
    );
    const derived = deriveSourceRepo(root);
    expect(derived?.slug).toBe("earendil-works/pi");
    expect(derived?.agreeing.toSorted()).toEqual(
      ["packages/agent/package.json", "packages/coding-agent/package.json"].toSorted(),
    );
    expect(derived?.disagreeing).toEqual([]);
  });

  it("picks the majority slug and reports the disagreeing manifest — a stale re-vendor, not a crash", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    writeManifest(
      root,
      "packages/coding-agent/package.json",
      "git+https://github.com/earendil-works/pi.git",
    );
    writeManifest(
      root,
      "packages/agent/package.json",
      "git+https://github.com/earendil-works/pi.git",
    );
    writeManifest(root, "packages/ai/package.json", "git+https://github.com/badlogic/pi-mono.git");
    const derived = deriveSourceRepo(root);
    expect(derived?.slug).toBe("earendil-works/pi");
    expect(derived?.disagreeing).toEqual(["packages/ai/package.json"]);
  });

  it("returns undefined when no vendored manifest exists yet (pre-vendor checkout)", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    expect(deriveSourceRepo(root)).toBeUndefined();
  });

  it("skips a malformed manifest instead of throwing", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    const full = join(root, "packages/coding-agent/package.json");
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, "{ not json");
    writeManifest(
      root,
      "packages/agent/package.json",
      "git+https://github.com/earendil-works/pi.git",
    );
    expect(deriveSourceRepo(root)?.slug).toBe("earendil-works/pi");
  });

  it("skips a non-GitHub repository.url rather than guessing", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    writeManifest(
      root,
      "packages/coding-agent/package.json",
      "git+https://gitlab.com/somewhere/else.git",
    );
    expect(deriveSourceRepo(root)).toBeUndefined();
  });
});
