import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fallbackNotice } from "../src/utils/fallback-notice.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const source = (...parts: string[]): string =>
  readFileSync(join(testDir, "..", "src", ...parts), "utf8");

describe("fallback notice convention", () => {
  it("uses one stable format for every user-visible degradation", () => {
    expect(fallbackNotice("capability", "reduced path", "run repair")).toBe(
      "fallback: capability unavailable - reduced path; run repair",
    );
  });

  it("keeps search binary fallback loud at its public tool boundary", () => {
    for (const [file, tool] of [
      ["core/tools/find.ts", "fd"],
      ["core/tools/grep.ts", "rg"],
    ] as const) {
      const text = source(...file.split("/"));
      expect(text).toContain(`ensureTool("${tool}")`);
      expect(text).not.toContain(`ensureTool("${tool}", true)`);
    }
  });

  it("requires fallback-producing resolvers to classify loud and safe-silent paths", () => {
    const tools = source("utils", "tools-manager.ts");
    expect(tools).toContain('import { fallbackNotice } from "./fallback-notice.ts"');
    expect(tools.match(/fallbackNotice\(/gu)).toHaveLength(2);
    expect(tools).toContain("Safe-silent: this probe only chooses a later loud pure-JS fallback.");

    const shell = source("utils", "shell.ts");
    expect(shell).toContain(
      "Safe-silent: final POSIX-sh fallback carries its user-visible notice.",
    );
    expect(shell).toContain("notice: fallbackNotice(");

    const models = source("core", "model-resolver.ts");
    expect(models.match(/fallbackNotice\(/gu)).toHaveLength(2);
  });
});
