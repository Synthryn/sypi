import { afterAll, describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.ts";
import { configuration, DEFAULTS } from "../src/config.ts";
import { makeWorkspace } from "./fixture.ts";

const workspace = makeWorkspace();
afterAll(workspace.remove);
const commands = (root: string, settings: unknown = null) =>
  analyze(root, configuration(settings)).commands.map((c) => c.command);

describe("analyze", () => {
  it("reads scripts with the package manager the lockfile names", () => {
    const list = commands(workspace.root);
    expect(list).toContain("pnpm run build");
    expect(list).toContain("pnpm run test:e2e");
    expect(list).not.toContain("pnpm run postinstall");
    expect(list.indexOf("pnpm run build")).toBeLessThan(list.indexOf("pnpm run test"));
  });

  it("reads Makefile targets, leaving out special targets", () => {
    const list = commands(workspace.root);
    expect(list).toContain("make build");
    expect(list).toContain("make release");
    expect(list).not.toContain("make .PHONY");
  });

  it("reads conventions from config files", () => {
    const { conventions } = analyze(workspace.root, DEFAULTS);
    expect(conventions).toContain("Indentation: space (2) (.editorconfig)");
    expect(conventions).toContain("TypeScript strict mode is on");
    expect(conventions).toContain("Node >=22");
  });

  it("lists folders with their own description, skipping ignored ones", () => {
    const { layout } = analyze(workspace.root, DEFAULTS);
    expect(layout.map((f) => f.path)).toEqual(["docs", "src"]);
    expect(layout[0]?.note).toBe("Guides for contributors.");
  });

  it("follows layoutDepth, layoutEntries and ignore", () => {
    const deep = makeWorkspace({
      "a/b/c/readme.txt": "x",
      "a/b/d/readme.txt": "x",
      "z/readme.txt": "x",
    });
    const paths = (settings: unknown) =>
      analyze(deep.root, configuration(settings)).layout.map((f) => f.path);
    expect(paths({ layoutDepth: 1 })).toEqual(["a", "z"]);
    expect(paths({ layoutDepth: 3 })).toEqual(["a", "a/b", "a/b/c", "a/b/d", "z"]);
    expect(paths({ layoutDepth: 3, layoutEntries: 5, ignore: ["z", "d"] })).toEqual([
      "a",
      "a/b",
      "a/b/c",
    ]);
    deep.remove();
  });

  it("reads Cargo, Go and Python projects", () => {
    const mixed = makeWorkspace({
      "Cargo.toml": '[workspace]\nmembers = ["a"]\n',
      "go.mod": "module example.com/x\n",
      "pyproject.toml":
        '[project]\nname = "p"\n[tool.ruff]\nline-length = 100\n[tool.pytest.ini_options]\n',
      "uv.lock": "",
    });
    const list = commands(mixed.root);
    expect(list).toContain("cargo test --workspace");
    expect(list).toContain("go vet ./...");
    expect(list).toContain("uv run ruff check .");
    expect(list).toContain("uv run pytest");
    expect(analyze(mixed.root, DEFAULTS).conventions).toContain("Python line length 100");
    mixed.remove();
  });

  it("records the context files that exist", () => {
    const { existing } = analyze(
      workspace.root,
      configuration({ contextFiles: ["README.md", "MISSING.md"] }),
    );
    expect(existing.map((f) => f.path)).toEqual(["README.md"]);
  });
});

describe("configuration", () => {
  it("refuses a file name with a path and unknown sections", () => {
    expect(() => configuration({ fileName: "../x.md" })).toThrow(/fileName/u);
    expect(() => configuration({ fileName: "a/b.md" })).toThrow(/fileName/u);
    expect(() => configuration({ sections: ["overview", "nope"] })).toThrow(/sections/u);
    expect(() => configuration({ sections: [] })).toThrow(/sections/u);
    expect(() => configuration({ maxBytes: 10 })).toThrow(/maxBytes/u);
    expect(() => configuration({ other: 1 })).toThrow(/unknown other/u);
  });
});
