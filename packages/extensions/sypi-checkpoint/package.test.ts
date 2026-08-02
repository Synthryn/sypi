import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface PackReport {
  readonly files: readonly { readonly path: string }[];
}

function packedRuntimeFiles(): readonly string[] {
  const cache = mkdtempSync(join(tmpdir(), "sypi-checkpoint-pack-"));
  try {
    const output = execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--cache", cache],
      { cwd: new URL(".", import.meta.url), encoding: "utf8" },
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
    return files.map((file) => file.path).toSorted();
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
});
