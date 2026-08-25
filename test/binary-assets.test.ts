import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

interface AgentManifest {
  readonly copyBinaryAssets: string;
  readonly files: readonly string[];
}

/**
 * Throws rather than defaulting: an unreadable manifest would otherwise leave
 * both assertions below comparing against empty values and passing on nothing.
 */
function readAgentManifest(): AgentManifest {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "packages", "coding-agent", "package.json"), "utf8"),
  );
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("the coding-agent manifest is not an object");
  }
  const record = parsed as { scripts?: Record<string, unknown>; files?: unknown };
  const copy = record.scripts?.["copy-binary-assets"];
  if (typeof copy !== "string") {
    throw new Error("the coding-agent manifest has no copy-binary-assets script");
  }
  if (!Array.isArray(record.files) || !record.files.every((entry) => typeof entry === "string")) {
    throw new Error("the coding-agent manifest has no files roster");
  }
  return { copyBinaryAssets: copy, files: record.files };
}

const manifest = readAgentManifest();

describe("standalone binary assets", () => {
  it("does not stage local changelog or documentation trees", () => {
    expect(manifest.copyBinaryAssets).toContain("THIRD-PARTY-NOTICES");
    expect(manifest.copyBinaryAssets).not.toMatch(
      /README\.md|CHANGELOG\.md|cp -r docs|cp -r examples/u,
    );
  });
  it("ships one roster asset set in npm packages and binary distributions", () => {
    expect(manifest.files).toContain("dist/**/*.md");
    expect(manifest.copyBinaryAssets).toContain("src/core/agents/*.md dist/agents/");
  });
});
