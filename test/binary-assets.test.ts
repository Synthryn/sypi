import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function binaryAssetCopyCommand(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(join(ROOT, "packages", "coding-agent", "package.json"), "utf8"),
  );
  if (manifest === null || typeof manifest !== "object" || !("scripts" in manifest)) return "";
  const scripts: unknown = manifest.scripts;
  if (scripts === null || typeof scripts !== "object" || !("copy-binary-assets" in scripts))
    return "";
  return typeof scripts["copy-binary-assets"] === "string" ? scripts["copy-binary-assets"] : "";
}

describe("standalone binary assets", () => {
  it("does not stage local changelog or documentation trees", () => {
    const command = binaryAssetCopyCommand();
    expect(command).toContain("THIRD-PARTY-NOTICES");
    expect(command).not.toMatch(/README\.md|CHANGELOG\.md|cp -r docs|cp -r examples/u);
  });
});
