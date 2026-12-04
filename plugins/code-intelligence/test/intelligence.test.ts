import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { EditedFiles } from "../src/check.ts";
import { DEFAULT_LIMITS, limitsOf } from "../src/limits.ts";
import { outline } from "../src/outline.ts";
import { presetServer } from "../src/presets.ts";
import { repoMap } from "../src/repo-map.ts";

let workspace = "";
beforeAll(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-intelligence-")));
  mkdirSync(join(workspace, "src"));
  writeFileSync(
    join(workspace, "src/shapes.ts"),
    [
      "export interface Shape { area(): number; name: string }",
      "export class Square implements Shape {",
      "  constructor(private side: number)",
      "  area(): number { return this.side ** 2; }",
      "  name = 'square';",
      "}",
      "export const double = (n: number): number => n * 2;",
      "const hidden = 1",
      "export type Id = string;",
      "",
    ].join("\n"),
  );
  writeFileSync(join(workspace, "src/popular.ts"), "export function shared() { return 1; }\n");
  writeFileSync(join(workspace, "src/lonely.ts"), "export function alone() { return 2; }\n");
  writeFileSync(
    join(workspace, "src/a.ts"),
    "import { shared } from './popular.js';\nexport const a = shared();\n",
  );
  writeFileSync(
    join(workspace, "src/b.ts"),
    "import { shared } from './popular';\nexport const b = shared();\n",
  );
  writeFileSync(join(workspace, "notes.txt"), "def f(): pass\n");
  writeFileSync(join(workspace, "notes.py"), "def f(): pass\n");
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

it("outlines signatures without bodies, nested under their class, and counts what the cap hides", async () => {
  const full = await outline(join(workspace, "src/shapes.ts"), workspace, DEFAULT_LIMITS);
  expect(full["rows"]).toEqual([
    ["1", "interface", "export interface Shape"],
    ["1", "method", "  area(): number"],
    ["1", "property", "  name: string"],
    ["2", "class", "export class Square implements Shape"],
    ["3", "constructor", "  constructor(private side: number)"],
    ["4", "method", "  area(): number"],
    ["5", "property", "  name = 'square'"],
    ["7", "function", "export const double = (n: number): number =>"],
    ["8", "const", "const hidden = 1"],
    ["9", "type", "export type Id = string"],
  ]);
  const capped = await outline(join(workspace, "src/shapes.ts"), workspace, {
    ...DEFAULT_LIMITS,
    outlineMaxSymbols: 2,
  });
  expect(capped).toMatchObject({ count: 10, truncated: true });
  expect(capped["rows"]).toHaveLength(2);
});

it("refuses an outline of a language it cannot read or the setting leaves out, and reads an enabled one", async () => {
  await expect(outline(join(workspace, "notes.txt"), workspace, DEFAULT_LIMITS)).rejects.toThrow(
    "Unsupported",
  );
  const only = { ...DEFAULT_LIMITS, outlineLanguages: ["typescript"] };
  await expect(outline(join(workspace, "notes.py"), workspace, only)).rejects.toThrow(
    "Unsupported",
  );
  expect(await outline(join(workspace, "notes.py"), workspace, DEFAULT_LIMITS)).toMatchObject({
    rows: [["1", "function", "def f()"]],
  });
});

it("reports only findings new since the previous check of the file, and only errors when asked", async () => {
  let reported = [{ severity: 1, message: "bad" }];
  const backend = {
    workspace,
    invoke: () =>
      Promise.resolve({
        items: reported.map((item, index) => ({
          range: { start: { line: index } },
          code: "X",
          ...item,
        })),
      }),
  };
  const edited = new EditedFiles();
  const run = (input: object) =>
    edited.check(
      backend,
      { files: ["src/a.ts"], ...input },
      new AbortController().signal,
      DEFAULT_LIMITS,
    );
  expect(await run({ onlyNew: true })).toMatchObject({
    count: 1,
    summary: "1 error in 1 file (new)",
  });
  // The same finding, now on another line, is not new; a second message is.
  reported = [
    { severity: 2, message: "late" },
    { severity: 1, message: "bad" },
  ];
  const second = await run({ onlyNew: true });
  expect(second).toMatchObject({ count: 1 });
  expect(second["rows"]).toEqual([["src/a.ts", "1", "⚠ warning", "X late"]]);
  expect(await run({ onlyNew: true })).toMatchObject({ count: 0, summary: "No new diagnostics" });
  expect(await run({})).toMatchObject({ count: 2 });
  expect(await run({ severity: "error" })).toMatchObject({ count: 1 });
  await expect(
    edited.check(backend, { files: ["a", "b", "c"] }, new AbortController().signal, {
      ...DEFAULT_LIMITS,
      diagnosticsMaxFiles: 2,
    }),
  ).rejects.toThrow("diagnosticsMaxFiles");
});

it("starts a preset server only when the user listed it, or an installed one is offered", () => {
  const bin = join(workspace, "bin");
  mkdirSync(bin);
  const gopls = join(bin, "gopls");
  writeFileSync(gopls, "#!/bin/sh\n");
  chmodSync(gopls, 0o755);
  expect(presetServer("go", [], false, [bin])).toBeUndefined();
  expect(presetServer("go", ["go"], false, [bin])).toMatchObject({
    command: gopls,
    args: ["serve"],
    listed: true,
  });
  expect(presetServer("rust", ["go"], false, [bin])).toBeUndefined();
  expect(() => presetServer("c", ["c"], false, [bin])).toThrow("Unavailable: clangd");
  // Offered, not listed: the installed candidate is named so the person can be asked about it.
  expect(presetServer("go", [], true, [bin])).toMatchObject({ command: gopls, listed: false });
  expect(() => presetServer("rust", [], true, [bin])).toThrow("rust-analyzer is not installed");
  // A language with several presets uses whichever is installed.
  const basedpyright = join(bin, "basedpyright-langserver");
  writeFileSync(basedpyright, "#!/bin/sh\n");
  chmodSync(basedpyright, 0o755);
  expect(presetServer("python", [], true, [bin])).toMatchObject({ command: basedpyright });
});

it("accepts known presets and a boolean map switch, and refuses anything else", () => {
  expect(limitsOf({ serverPresets: "go, rust", repoMap: true })).toMatchObject({
    serverPresets: ["go", "rust"],
    repoMap: true,
  });
  expect(() => limitsOf({ serverPresets: "go,nope" })).toThrow('unknown preset "nope"');
  expect(() => limitsOf({ repoMap: "yes" })).toThrow("repoMap");
  expect(() => limitsOf({ repoMapBudget: 5 })).toThrow("repoMapBudget");
});

it("maps the most-imported files first and lists only exports", async () => {
  const text = await repoMap(workspace, DEFAULT_LIMITS);
  const lines = text.split("\n").slice(1);
  expect(lines[0]).toBe("src/popular.ts: shared()");
  expect(text).toContain("src/shapes.ts: Shape, Square, double(), Id");
  expect(text).not.toContain("hidden");
});
