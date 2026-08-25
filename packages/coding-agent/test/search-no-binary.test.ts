/**
 * The find and grep tools with neither a system nor a vendored binary in
 * reach. This is the state a fresh machine, a locked-down sandbox and every
 * CI runner without a package step is in, and it must produce results rather
 * than an error about a download.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ensureToolMock = vi.hoisted(() =>
  vi.fn<() => Promise<string | undefined>>(async () => undefined),
);

vi.mock("../src/utils/tools-manager.ts", () => ({
  ensureTool: ensureToolMock,
  getToolPath: (): string | null => null,
  getVendoredBinDir: (): string => "",
}));

let root: string;

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "search-no-binary-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "alpha.ts"), "export const needle = 1;\n");
  writeFileSync(join(root, "src", "beta.ts"), "export const other = 2;\n");
  writeFileSync(join(root, ".gitignore"), "ignored/\n");
  mkdirSync(join(root, "ignored"), { recursive: true });
  writeFileSync(join(root, "ignored", "gamma.ts"), "export const needle = 3;\n");
});

beforeEach(() => {
  vi.resetModules();
  ensureToolMock.mockClear();
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("search with no binary available", () => {
  it("find returns matching paths instead of failing", async () => {
    const { createFindTool } = await import("../src/core/tools/find.ts");
    const tool = createFindTool(root);
    const result = await tool.execute("call", { pattern: "*.ts" });
    const output = text(result);
    expect(output).toContain("src/alpha.ts");
    expect(output).toContain("src/beta.ts");
    expect(output).not.toContain("gamma.ts");
    expect(ensureToolMock).toHaveBeenCalledWith("fd");
  });

  it("find reports an unknown path rather than a missing tool", async () => {
    const { createFindTool } = await import("../src/core/tools/find.ts");
    const tool = createFindTool(root);
    await expect(tool.execute("call", { pattern: "*.ts", path: "nowhere" })).rejects.toThrow(
      /Path not found/u,
    );
  });

  it("grep returns matching lines instead of failing", async () => {
    const { createGrepTool } = await import("../src/core/tools/grep.ts");
    const tool = createGrepTool(root);
    const output = text(await tool.execute("call", { pattern: "needle" }));
    expect(output).toContain("src/alpha.ts:1:");
    expect(output).not.toContain("gamma.ts");
    expect(ensureToolMock).toHaveBeenCalledWith("rg");
  });

  it("grep reports no matches rather than a missing tool", async () => {
    const { createGrepTool } = await import("../src/core/tools/grep.ts");
    const tool = createGrepTool(root);
    expect(text(await tool.execute("call", { pattern: "haystack" }))).toBe("No matches found");
  });

  it("grep honours the match limit", async () => {
    const { createGrepTool } = await import("../src/core/tools/grep.ts");
    const tool = createGrepTool(root);
    const output = text(await tool.execute("call", { pattern: "export", limit: 1 }));
    expect(output).toContain("1 matches limit reached");
  });
});
