import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deriveSourceRepo } from "./repo.ts";

function writeBaseline(root: string, text: string): void {
  const full = join(root, "packages", "UPSTREAM.md");
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
}

describe("deriveSourceRepo", () => {
  let root: string;

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("derives owner/repo from the vendoring baseline", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    writeBaseline(root, "- Source repository: `earendil-works/pi`\n");
    expect(deriveSourceRepo(root)?.slug).toBe("earendil-works/pi");
  });

  it("returns undefined when the vendoring baseline is absent", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    expect(deriveSourceRepo(root)).toBeUndefined();
  });

  it("returns undefined for a baseline without a source repository", () => {
    root = mkdtempSync(join(tmpdir(), "upstream-repo-"));
    writeBaseline(root, "# Upstream baseline\n");
    expect(deriveSourceRepo(root)).toBeUndefined();
  });

  it("pins the resolved slug to this checkout's UPSTREAM.md baseline", () => {
    expect(deriveSourceRepo()?.slug).toBe("earendil-works/pi");
  });
});
