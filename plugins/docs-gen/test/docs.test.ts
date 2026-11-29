import { execFileSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { draftChangelog, entryOf, mergeChangelog } from "../src/changelog.ts";
import { configuration } from "../src/config.ts";
import { draftExplain, importsOf, summaryOfFile } from "../src/explain.ts";
import { parseNumstat, parseStatus } from "../src/git.ts";
import { draftReadme } from "../src/readme.ts";
import { cleanup, folder } from "./helpers.ts";

afterEach(cleanup);
const config = configuration(null);

const PKG = JSON.stringify({
  name: "@acme/widget",
  description: "Makes widgets.",
  scripts: { build: "tsc", test: "vitest run", start: "node dist/main.js" },
  repository: { url: "git+https://example.com/acme/widget.git" },
});

it("drafts a README for a project that has none, from package.json and the layout", () => {
  const root = folder({
    "package.json": PKG,
    "pnpm-lock.yaml": "",
    "src/main.ts": "",
    "src/util.ts": "",
    "docs/a.md": "",
  });
  const { draft, notes } = draftReadme(root, "", config);
  expect(draft).toMatchObject({ label: "README.md", before: "", digest: null, problem: "" });
  expect(draft.after).toBe(
    [
      "# widget",
      "",
      "Makes widgets.",
      "",
      "## Install",
      "",
      "<!-- docs-gen:install -->",
      "",
      "```sh",
      "git clone https://example.com/acme/widget.git",
      "pnpm install",
      "```",
      "",
      "## Usage",
      "",
      "<!-- docs-gen:usage -->",
      "",
      "```sh",
      "pnpm start",
      "```",
      "",
      "## Scripts",
      "",
      "<!-- docs-gen:scripts -->",
      "",
      "- `pnpm build` — `tsc`",
      "- `pnpm test` — `vitest run`",
      "- `pnpm start` — `node dist/main.js`",
      "",
      "## Structure",
      "",
      "<!-- docs-gen:structure -->",
      "",
      "```text",
      "docs/",
      "  a.md",
      "src/",
      "  main.ts",
      "  util.ts",
      "package.json",
      "pnpm-lock.yaml",
      "```",
      "",
    ].join("\n"),
  );
  expect(notes).toContain("Install: added.");
});

it("updates a README: keeps hand-written sections, refreshes generated ones, appends missing ones", () => {
  const existing = [
    "# Widget",
    "",
    "Hand written intro.",
    "",
    "## Install",
    "",
    "Run the installer by hand.",
    "",
    "## Scripts",
    "",
    "<!-- docs-gen:scripts -->",
    "",
    "- `old` — `stale`",
    "",
    "## License",
    "",
    "MIT",
    "",
  ].join("\n");
  const root = folder({ "package.json": PKG, "README.md": existing, "src/a.ts": "" });
  const { draft, notes } = draftReadme(root, "README.md", config);
  expect(notes).toEqual([
    expect.stringMatching(/^Install: kept, it is hand-written/u),
    "Usage: added.",
    "Scripts: refreshed.",
    "Structure: added.",
  ]);
  expect(draft.after).toContain(
    "Hand written intro.\n\n## Install\n\nRun the installer by hand.\n\n## Scripts",
  );
  expect(draft.after).toContain("- `npm run build` — `tsc`");
  expect(draft.after).not.toContain("stale");
  expect(draft.after.indexOf("## License")).toBeLessThan(draft.after.indexOf("## Usage"));
  // A second run changes nothing.
  const again = draftReadme(
    folder({ "package.json": PKG, "README.md": draft.after, "src/a.ts": "" }),
    "README.md",
    config,
  );
  expect(again.draft.after).toBe(draft.after);
});

it("reads Python, Rust and Go projects", () => {
  const py = folder({
    "pyproject.toml":
      '[project]\nname = "tool"\ndescription = "A tool"\n\n[project.scripts]\ntool = "tool.cli:main"\n',
  });
  expect(draftReadme(py, "", config).draft.after).toContain("pip install -e .");
  expect(draftReadme(py, "", config).draft.after).toContain("- `tool` — `tool.cli:main`");
  expect(
    draftReadme(folder({ "Cargo.toml": '[package]\nname = "crate"\n' }), "", config).draft.after,
  ).toContain("cargo run");
  expect(
    draftReadme(
      folder({ "go.mod": "module example.com/x\n\ngo 1.22\n", Makefile: "build:\n\tgo build\n" }),
      "",
      config,
    ).draft.after,
  ).toContain("- `make build`");
});

it("refuses a README target that is not Markdown", () => {
  expect(() => draftReadme(folder(), "notes.txt", config)).toThrow(/not a Markdown file/u);
});

it("parses git's NUL-separated status and numstat, renames included", () => {
  const status = parseStatus([
    "A",
    "new.ts",
    "M",
    "a.ts",
    "R100",
    "old.ts",
    "moved.ts",
    "D",
    "gone.ts",
    "",
  ]);
  expect(status).toEqual([
    { status: "A", path: "new.ts" },
    { status: "M", path: "a.ts" },
    { status: "R", path: "moved.ts", from: "old.ts" },
    { status: "D", path: "gone.ts" },
  ]);
  expect([
    ...parseNumstat(["3\t1\ta.ts", "5\t0\t", "old.ts", "moved.ts", "-\t-\timg.png", ""]),
  ]).toEqual([
    ["a.ts", [3, 1]],
    ["moved.ts", [5, 0]],
    ["img.png", [null, null]],
  ]);
});

const change = (status: string, path: string, from?: string) => ({
  status,
  path,
  added: 1,
  removed: 0,
  ...(from ? { from } : {}),
});

it("sorts staged files into Keep a Changelog categories and folds tests, docs and lockfiles", () => {
  const entry = entryOf([
    change("A", "src/new.ts"),
    change("M", "src/a.ts"),
    change("D", "src/old.ts"),
    change("R", "src/moved.ts", "src/was.ts"),
    change("M", "src/a.test.ts"),
    change("M", "README.md"),
    change("M", "pnpm-lock.yaml"),
  ]);
  expect([...entry]).toEqual([
    ["Added", ["Add `src/new.ts`."]],
    [
      "Changed",
      [
        "Update `src/a.ts`.",
        "Rename `src/was.ts` to `src/moved.ts`.",
        "Update 1 test file.",
        "Update 1 documentation file.",
      ],
    ],
    ["Removed", ["Remove `src/old.ts`."]],
  ]);
  const many = entryOf(Array.from({ length: 8 }, (_, at) => change("A", `pkg/lib/f${at}.ts`)));
  expect(many.get("Added")).toEqual(["Add 8 files in `pkg/lib`."]);
});

it("merges an entry under Unreleased, appending to a category and not repeating a line", () => {
  const entry = new Map([
    ["Added", ["Add `x.ts`."]],
    ["Changed", ["Update `a.ts`."]],
  ] as const);
  const existing =
    "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Add `x.ts`.\n- Add `y.ts`.\n\n## [1.0.0] - 2026-01-01\n\n### Added\n\n- First.\n";
  expect(mergeChangelog(existing, entry)).toBe(
    "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Add `x.ts`.\n- Add `y.ts`.\n\n### Changed\n\n- Update `a.ts`.\n\n## [1.0.0] - 2026-01-01\n\n### Added\n\n- First.\n",
  );
  expect(mergeChangelog(undefined, entry)).toBe(
    "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Add `x.ts`.\n\n### Changed\n\n- Update `a.ts`.\n",
  );
  expect(mergeChangelog("# Changelog\n\n## [1.0.0]\n\n- First.\n", entry)).toBe(
    "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Add `x.ts`.\n\n### Changed\n\n- Update `a.ts`.\n\n## [1.0.0]\n\n- First.\n",
  );
});

it("drafts the changelog entry from what is really staged in a git repository", async () => {
  const root = folder({
    "src/a.ts": "export const a = 1;\n",
    "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n",
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  await expect(draftChangelog(root, "", config)).rejects.toThrow(/Nothing is staged/u);
  git("add", "src/a.ts");
  const { draft, changes } = await draftChangelog(root, "", config);
  expect(changes).toEqual([{ status: "A", path: "src/a.ts", added: 1, removed: 0 }]);
  expect(draft.after).toBe("# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Add `src/a.ts`.\n");
  await expect(draftChangelog(folder(), "", config)).rejects.toThrow(/not a git repository/u);
});

it("reads a file's own summary from its header comment or docstring", () => {
  expect(summaryOfFile("typescript", "/**\n * Parses the thing. And more.\n */\nexport {}\n")).toBe(
    "Parses the thing.",
  );
  expect(summaryOfFile("typescript", "// Reads input. Then\n// more.\nimport x from 'y';\n")).toBe(
    "Reads input.",
  );
  expect(summaryOfFile("python", '"""Loads configs.\n\nMore."""\nimport os\n')).toBe(
    "Loads configs.",
  );
  expect(summaryOfFile("go", "// Package demo does things.\npackage demo\n")).toBe(
    "Package demo does things.",
  );
  expect(summaryOfFile("rust", "//! Crate docs here.\n\nuse x;\n")).toBe("Crate docs here.");
  expect(summaryOfFile("typescript", "import x from 'y';\n")).toBe("");
});

it("resolves imports to the folder's own files", () => {
  const files = new Set([
    "a.ts",
    "b.ts",
    "lib/index.ts",
    "lib/c.ts",
    "m.py",
    "pkg/__init__.py",
    "pkg/n.py",
    "x.rs",
    "y/mod.rs",
  ]);
  expect(
    importsOf(
      "typescript",
      "a.ts",
      `import { b } from "./b.js";\nexport * from "./lib";\nimport z from "zod";\n`,
      files,
    ).toSorted(),
  ).toEqual(["b.ts", "lib/index.ts"]);
  expect(
    importsOf(
      "python",
      "pkg/n.py",
      "from . import m\nfrom .. import q\nimport pkg\n",
      files,
    ).toSorted(),
  ).toEqual(["pkg/__init__.py"]);
  expect(
    importsOf("rust", "lib.rs", "mod x;\nmod y;\nuse crate::x::Foo;\n", files).toSorted(),
  ).toEqual(["x.rs", "y/mod.rs"]);
});

it("explains a folder: languages, entry points, shared modules and who imports whom", () => {
  const root = folder({
    "core/index.ts":
      "/** Public surface. */\nimport { a } from './a.ts';\nimport { b } from './b.ts';\nexport { a, b };\n",
    "core/a.ts": "// Alpha logic.\nimport { util } from './util.ts';\nexport const a = util;\n",
    "core/b.ts": "import { util } from './util.ts';\nexport const b = util;\n",
    "core/util.ts": "/** Helpers. */\nexport const util = 1;\n",
    "core/sub/deep.py": '"""Deep."""\n',
    "core/a.test.ts": "x",
    "core/node_modules/n.ts": "x",
  });
  const { draft, modules } = draftExplain(root, "core", config);
  expect(draft).toMatchObject({
    label: "core/ARCHITECTURE.md",
    digest: null,
    before: "",
    problem: "",
  });
  expect(modules.map((module) => [module.path, module.imports, module.usedBy])).toEqual([
    ["a.ts", ["util.ts"], ["index.ts"]],
    ["b.ts", ["util.ts"], ["index.ts"]],
    ["index.ts", ["a.ts", "b.ts"], []],
    ["sub/deep.py", [], []],
    ["util.ts", [], ["a.ts", "b.ts"]],
  ]);
  expect(draft.after).toContain("holds 5 source files");
  expect(draft.after).toContain("TypeScript 4 files");
  expect(draft.after).toContain("## Entry points\n\n- `index.ts` — Public surface.");
  expect(draft.after).toContain("- `util.ts` — used by 2 files: Helpers.");
  expect(draft.after).toContain("| `index.ts` | 4 | Public surface. | `a.ts`, `b.ts` |  |");
  expect(draft.after).toContain("- `sub/` — 1 file");
  expect(() => draftExplain(root, "core/index.ts", config)).toThrow(/not a folder/u);
});

it("settings: defaults, per-language styles, limits and errors", () => {
  expect(configuration(null).styles).toEqual({
    typescript: "tsdoc",
    javascript: "jsdoc",
    python: "google",
    go: "godoc",
    rust: "rustdoc",
  });
  const set = configuration({
    styles: { python: "numpy", typescript: "jsdoc" },
    maxFiles: 3,
    includePrivate: true,
    ignore: ["gen*"],
  });
  expect(set).toMatchObject({ maxFiles: 3, includePrivate: true, ignore: ["gen*"] });
  expect(set.styles).toMatchObject({ python: "numpy", typescript: "jsdoc", rust: "rustdoc" });
  for (const bad of [
    { styles: { python: "sphinx" } },
    { styles: { cobol: "x" } },
    { styles: [] },
    { maxFiles: 0 },
    { maxFiles: 41 },
    { includePrivate: "yes" },
    { ignore: ["a/b"] },
    { runLabel: "a\nb" },
    { nope: 1 },
    5,
  ])
    expect(() => configuration(bad), JSON.stringify(bad)).toThrow(
      /Invalid docs-gen configuration/u,
    );
});
