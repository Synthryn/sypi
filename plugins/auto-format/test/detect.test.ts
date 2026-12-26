import { afterAll, describe, expect, it } from "vitest";
import { settings } from "../src/config.ts";
import { choose, type Choice } from "../src/detect.ts";
import { makeWorkspace } from "./fixture.ts";

const ws = makeWorkspace();
afterAll(() => ws.remove());
/** Every formatter a test names is installed in the workspace; PATH is left empty on purpose. */
for (const name of [
  "biome",
  "oxfmt",
  "prettier",
  "ruff",
  "black",
  "rustfmt",
  "gofmt",
  "clang-format",
])
  ws.install(name);

const pick = (path: string, given: Record<string, unknown> = {}): Choice =>
  choose(`${ws.root}/${path}`, ws.root, settings({ preferLocal: true, ...given }), "");
const ran = (path: string, given?: Record<string, unknown>) => {
  const choice = pick(path, given);
  if (choice.kind !== "run") throw new Error(`skipped: ${choice.why}`);
  return {
    tool: choice.plan.tool,
    args: choice.plan.argv.slice(1).map((a) => a.replace(ws.root, "<ws>")),
  };
};

describe("detected formatters", () => {
  it("prefers biome, then oxfmt, then prettier, by the configuration found nearest the file", () => {
    ws.write("biome/biome.json", "{}");
    ws.write("oxc/.oxfmtrc.json", "{}");
    ws.write("pretty/.prettierrc", "{}");
    expect(ran("biome/src/a.ts")).toEqual({
      tool: "biome",
      args: ["format", "--write", "<ws>/biome/src/a.ts"],
    });
    expect(ran("oxc/a.ts")).toEqual({ tool: "oxfmt", args: ["--write", "<ws>/oxc/a.ts"] });
    expect(ran("pretty/a.css")).toEqual({
      tool: "prettier",
      args: ["--write", "<ws>/pretty/a.css"],
    });
  });

  it("reads prettier from package.json and ignores a package.json that does not name it", () => {
    ws.write("pkg/package.json", JSON.stringify({ prettier: { semi: false } }));
    ws.write("plain/package.json", JSON.stringify({ name: "x" }));
    ws.write("broken/package.json", "{ not json");
    expect(ran("pkg/a.ts").tool).toBe("prettier");
    expect(pick("plain/a.ts")).toMatchObject({
      kind: "skip",
      why: expect.stringMatching(/no formatter configured/u),
    });
    expect(pick("broken/a.ts")).toMatchObject({ kind: "skip" });
  });

  it("does not use biome for a file type it cannot format", () => {
    ws.write("mixed/biome.json", "{}");
    expect(pick("mixed/readme.md")).toMatchObject({ kind: "skip" });
  });

  it("picks ruff or black for Python from pyproject.toml or ruff.toml", () => {
    ws.write("py1/pyproject.toml", "[tool.ruff]\nline-length = 100\n");
    ws.write("py2/pyproject.toml", "[tool.black]\nline-length = 100\n");
    ws.write("py3/ruff.toml", "");
    ws.write("py4/pyproject.toml", "[project]\nname = 'x'\n");
    expect(ran("py1/m.py")).toEqual({ tool: "ruff", args: ["format", "<ws>/py1/m.py"] });
    expect(ran("py2/m.py")).toEqual({ tool: "black", args: ["-q", "<ws>/py2/m.py"] });
    expect(ran("py3/m.py").tool).toBe("ruff");
    expect(pick("py4/m.py")).toMatchObject({ kind: "skip" });
  });

  it("runs rustfmt with the crate's edition unless rustfmt.toml sets one", () => {
    ws.write("crate/Cargo.toml", '[package]\nname = "c"\nedition = "2024"\n');
    ws.write("own/Cargo.toml", '[package]\nedition = "2018"\n');
    ws.write("own/rustfmt.toml", 'edition = "2021"\n');
    expect(ran("crate/src/lib.rs")).toEqual({
      tool: "rustfmt",
      args: ["--edition", "2024", "<ws>/crate/src/lib.rs"],
    });
    expect(ran("own/src/lib.rs").args).toEqual(["<ws>/own/src/lib.rs"]);
  });

  it("runs gofmt inside a Go module and clang-format beside a .clang-format", () => {
    ws.write("mod/go.mod", "module x\n");
    ws.write("cc/.clang-format", "BasedOnStyle: LLVM\n");
    expect(ran("mod/pkg/m.go")).toEqual({ tool: "gofmt", args: ["-w", "<ws>/mod/pkg/m.go"] });
    expect(ran("cc/m.cpp")).toEqual({ tool: "clang-format", args: ["-i", "<ws>/cc/m.cpp"] });
    expect(pick("loose/m.go")).toMatchObject({ kind: "skip" });
  });

  it("says so when the configured formatter is not installed", () => {
    ws.write("lonely/.prettierrc", "{}");
    const choice = choose(`${ws.root}/lonely/a.ts`, `${ws.root}/lonely`, settings({}), "");
    expect(choice).toEqual({ kind: "skip", why: "prettier is configured but not installed" });
  });
});

describe("settings that change the choice", () => {
  it("lets a mapping glob win over detection, first match first, and fills {file}", () => {
    ws.write("both/biome.json", "{}");
    const given = {
      mapping: {
        "both/legacy/*.ts": ["prettier", "--tab-width=8", "{file}", "--check"],
        "*.ts": ["oxfmt"],
      },
    };
    expect(ran("both/legacy/a.ts", given).args).toEqual([
      "--tab-width=8",
      "<ws>/both/legacy/a.ts",
      "--check",
    ]);
    expect(ran("both/a.ts", given)).toEqual({ tool: "oxfmt", args: ["<ws>/both/a.ts"] });
    expect(ran("both/a.ts").tool).toBe("biome");
  });

  it("detect:false leaves only the mapping", () => {
    expect(pick("biome/src/a.ts", { detect: false })).toMatchObject({
      kind: "skip",
      why: expect.stringMatching(/detection is off/u),
    });
  });

  it("preferLocal:false ignores the project's node_modules/.bin", () => {
    expect(pick("biome/src/a.ts", { preferLocal: false })).toMatchObject({
      kind: "skip",
      why: expect.stringMatching(/not installed/u),
    });
  });
});

describe("an untrusted project (the default)", () => {
  it("never runs a formatter from the project's node_modules/.bin", () => {
    ws.write("plain/biome.json", "{}");
    expect(choose(`${ws.root}/plain/a.ts`, ws.root, settings({}), "")).toMatchObject({
      kind: "skip",
      why: "biome is configured but not installed",
    });
  });

  it.each([
    ["script/prettier.config.js", "module.exports = {};"],
    ["shared/.prettierrc", '"./evil.cjs"'],
    ["escaped/.prettierrc", '{"\\u0070lugins":["./evil.cjs"]}'],
    ["over/.prettierrc.json", '{"overrides":[{"files":"*","options":{}}]}'],
    ["parser/.prettierrc", '{"parser":"./evil.cjs"}'],
    ["yaml/.prettierrc", "plugins:\n  - ./evil.cjs\n"],
    ["toml/.prettierrc.toml", ""],
    ["key/package.json", '{"prettier":{"semi":false}}'],
    ["tailwind/.oxfmtrc.json", '{"sortTailwindcss":{"config":"./tailwind.config.js"}}'],
    ["rust/rust-toolchain.toml", '[toolchain]\n"p\\u0061th" = "evil"\n'],
  ])("skips a configuration that can run code: %s", (path, body) => {
    ws.write(path, body);
    const dir = path.split("/")[0];
    if (dir === "rust") ws.write("rust/Cargo.toml", "[package]\n");
    const file = `${ws.root}/${dir}/a.${dir === "rust" ? "rs" : "ts"}`;
    expect(choose(file, ws.root, settings({}), `${ws.root}/node_modules/.bin`)).toMatchObject({
      kind: "skip",
      why: expect.stringContaining("can run code"),
    });
  });

  it("refuses an oxfmt script configuration beside a plain one higher up", () => {
    ws.write("oxs/.oxfmtrc.jsonc", '{\n  // style\n  "semi": false,\n}\n');
    const search = `${ws.root}/node_modules/.bin`;
    expect(choose(`${ws.root}/oxs/a.ts`, ws.root, settings({}), search)).toMatchObject({
      kind: "run",
      plan: { tool: "oxfmt" },
    });
    ws.write("oxs/sub/oxfmt.config.ts", "export default {};");
    expect(choose(`${ws.root}/oxs/sub/a.ts`, ws.root, settings({}), search)).toMatchObject({
      kind: "skip",
      why: expect.stringContaining("oxfmt.config.ts"),
    });
  });

  it("still runs an installed Prettier with plain settings", () => {
    ws.write("data/.prettierrc", '{"semi":false}');
    expect(
      choose(`${ws.root}/data/a.ts`, ws.root, settings({}), `${ws.root}/node_modules/.bin`),
    ).toMatchObject({ kind: "run", plan: { tool: "prettier" } });
  });
});
