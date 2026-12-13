import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverTools, MAX_ENTRIES, MAX_SHADOWED, MAX_TOOLS } from "../src/discover.ts";
import { MAX_FILE_BYTES } from "../src/schema.ts";
import { lint, sandbox } from "./helpers.ts";

describe("discoverTools", () => {
  it("keeps the home tool when the workspace defines the same name, and reports the hidden workspace file", () => {
    const box = sandbox();
    box.putWorkspace("a.tool.json", { ...lint, description: "workspace" });
    box.putHome("a.tool.json", { ...lint, description: "home" });
    const found = discoverTools(box.workspace, box.home);
    expect(found.tools.map((tool) => [tool.name, tool.source, tool.description])).toEqual([
      ["lint", "home", "home"],
    ]);
    expect(found.shadowed).toEqual([{ name: "lint", file: ".sypi/tools/a.tool.json" }]);
    expect(found.errors).toEqual([]);
  });

  it("refuses a symlinked tool file, even one that points at a valid definition", () => {
    const box = sandbox();
    const target = join(mkdtempSync(join(tmpdir(), "custom-tools-link-")), "real.json");
    writeFileSync(target, JSON.stringify(lint));
    symlinkSync(target, join(box.workspace, ".sypi", "tools", "link.tool.json"));
    const found = discoverTools(box.workspace, box.home);
    expect(found.tools).toEqual([]);
    expect(found.errors.map((error) => error.file)).toEqual([".sypi/tools/link.tool.json"]);
    expect(found.errors[0]?.error).toMatch(/not a regular file/u);
  });

  it("reads only the first files of a crowded directory and says so once", () => {
    const box = sandbox();
    for (let i = 0; i < MAX_ENTRIES + 20; i += 1)
      box.putWorkspace(`t${String(i).padStart(3, "0")}.tool.json`, "{");
    const found = discoverTools(box.workspace, box.home);
    expect(found.errors).toHaveLength(MAX_ENTRIES + 1);
    expect(found.errors[0]?.error).toMatch(/only the first/u);
  });

  it("caps how many hidden workspace tools are reported", () => {
    const box = sandbox();
    box.putHome("lint.tool.json", lint);
    for (let i = 0; i < MAX_ENTRIES; i += 1) box.putWorkspace(`w${i}.tool.json`, lint);
    expect(discoverTools(box.workspace, box.home).shadowed).toHaveLength(MAX_SHADOWED);
  });

  it("reports a malformed file by name and still loads the others", () => {
    const box = sandbox();
    box.putWorkspace("a-bad.tool.json", "{ not json");
    box.putWorkspace("b-bad.tool.json", { ...lint, name: "Bad Name" });
    box.putWorkspace("c-good.tool.json", lint);
    box.putHome("d-bad.tool.json", { ...lint, name: "x", args: ["{missing}"] });
    const found = discoverTools(box.workspace, box.home);
    expect(found.tools.map((tool) => tool.name)).toEqual(["lint"]);
    expect(found.errors.map((error) => error.file)).toEqual([
      "~/.sypi/tools/d-bad.tool.json",
      ".sypi/tools/a-bad.tool.json",
      ".sypi/tools/b-bad.tool.json",
    ]);
  });

  it("refuses a file over the size cap and every tool past the count cap", () => {
    const box = sandbox();
    box.putWorkspace("big.tool.json", {
      ...lint,
      name: "big",
      description: "x".repeat(MAX_FILE_BYTES),
    });
    for (let i = 0; i < MAX_TOOLS + 3; i += 1)
      box.putWorkspace(`t${String(i).padStart(2, "0")}.tool.json`, { ...lint, name: `t${i}` });
    const found = discoverTools(box.workspace, box.home);
    expect(found.tools).toHaveLength(MAX_TOOLS);
    expect(found.errors).toHaveLength(4);
    expect(found.errors[0]?.file).toBe(".sypi/tools/big.tool.json");
    expect(found.tools.some((tool) => tool.name === "big")).toBe(false);
  });
});
