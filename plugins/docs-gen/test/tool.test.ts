import { matchesToolSchema } from "@synthryn/sypi/sdk/contributions";
import { afterEach, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

type Schemas = { inputSchema: never; outputSchema: never };
const [missingTool, applyTool] = manifest.tools as unknown as [Schemas, Schemas];
const validOut = (tool: Schemas, out: unknown) =>
  expect(
    matchesToolSchema(tool.outputSchema, out as never),
    JSON.stringify(out).slice(0, 500),
  ).toBe(true);
const valid = (tool: Schemas, input: unknown, out: unknown) => {
  expect(matchesToolSchema(tool.inputSchema, input as never)).toBe(true);
  validOut(tool, out);
};

const SRC =
  "export function add(a: number, b: number): number {\n  return a + b;\n}\n/** Documented. */\nexport const kept = 1;\nexport interface Shape {}\n";

it("the manifest names the command with an icon and aliases, the two tools and write consent", () => {
  expect(manifest.commands).toEqual([
    expect.objectContaining({ id: "docs-gen", icon: "markdown", aliases: ["gendocs", "document"] }),
  ]);
  expect(manifest.tools.map((tool) => tool.contributionId)).toEqual([
    "docs_gen_missing",
    "docs_gen_apply",
  ]);
  expect(manifest.tools.map((tool) => (tool.consent as { readOnly?: boolean }).readOnly)).toEqual([
    true,
    undefined,
  ]);
  expect(manifest.requestedCapabilities).toEqual(
    expect.arrayContaining(["workspace.write", "presentation.publish"]),
  );
});

it("docs_gen_missing lists undocumented exports with line, kind and signature, and writes nothing", async () => {
  const t = app(
    folder({
      "src/a.ts": SRC,
      "src/done.ts": "/** ok */\nexport const x = 1;\n",
      "lib.py": "def f(a):\n    return a\n",
    }),
  );
  const input = { path: "src" };
  const out = await t.call("docs_gen_missing", input);
  valid(missingTool, input, out);
  expect(out).toMatchObject({
    ok: true,
    files: 1,
    total: 2,
    truncated: false,
    summary: "2 undocumented symbols in 1 file.",
  });
  expect(out["symbols"]).toEqual([
    {
      path: "src/a.ts",
      line: 1,
      name: "add",
      kind: "function",
      language: "typescript",
      signature: "export function add(a: number, b: number): number {",
    },
    {
      path: "src/a.ts",
      line: 6,
      name: "Shape",
      kind: "interface",
      language: "typescript",
      signature: "export interface Shape {}",
    },
  ]);
  expect(t.writes).toEqual([]);
  const whole = await t.call("docs_gen_missing", {});
  expect(whole).toMatchObject({ files: 2, total: 3 });
  validOut(missingTool, whole);
});

it("docs_gen_missing honours limit and the maxFiles setting, and reports problems as results", async () => {
  const t = app(
    folder({
      "a.ts": "export const a = 1;\nexport const b = 1;\n",
      "b.ts": "export const c = 1;\n",
      "c.ts": "export const d = 1;\n",
    }),
    { maxFiles: 2 },
  );
  const limited = await t.call("docs_gen_missing", { limit: 1 });
  expect(limited).toMatchObject({ total: 4, truncated: true });
  expect(limited["symbols"] as unknown[]).toHaveLength(1);
  expect((limited["advice"] as string[]).join(" ")).toContain("narrow the path");
  for (const input of [
    { path: "../x" },
    { path: "nope" },
    { path: "a.ts", extra: 1 },
    { limit: 0 },
  ]) {
    const out = await t.call("docs_gen_missing", input);
    expect(out).toMatchObject({ ok: false, symbols: [] });
    expect(out["error"]).not.toBe("");
    validOut(missingTool, out);
  }
});

it("docs_gen_apply renders the model's text in the configured style and asks the host to write the file", async () => {
  const t = app(folder({ "src/a.ts": SRC }));
  const input = {
    path: "src/a.ts",
    entries: [
      {
        symbol: "add",
        summary: "Adds two numbers.",
        params: [{ name: "a", description: "The first." }],
        returns: "The sum.",
      },
      { symbol: "Shape", summary: "A geometric shape." },
      { symbol: "ghost", summary: "Nothing." },
      { symbol: "kept", summary: "Already documented." },
    ],
  };
  const out = await t.call("docs_gen_apply", input);
  valid(applyTool, input, out);
  expect(out).toMatchObject({
    ok: true,
    status: "written",
    applied: 2,
    path: "src/a.ts",
    unmatched: ["ghost", "kept"],
  });
  expect(t.writes).toHaveLength(1);
  expect(t.writes[0]).toMatchObject({
    kind: "workspace.write",
    expectedDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
  });
  expect(t.read("src/a.ts")).toBe(
    [
      "/**",
      " * Adds two numbers.",
      " *",
      " * @param a - The first.",
      " * @param b - The b.",
      " * @returns The sum.",
      " */",
      "export function add(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "/** Documented. */",
      "export const kept = 1;",
      "/** A geometric shape. */",
      "export interface Shape {}",
      "",
    ].join("\n"),
  );
});

it("docs_gen_apply writes nothing when the host declines, and says so", async () => {
  const t = app(folder({ "a.ts": SRC }), null, undefined, false);
  const out = await t.call("docs_gen_apply", {
    path: "a.ts",
    entries: [{ symbol: "add", summary: "Adds." }],
  });
  expect(out).toMatchObject({ ok: false, status: "declined", applied: 0 });
  expect(out["error"]).toContain("declined");
  expect(t.read("a.ts")).toBe(SRC);
  validOut(applyTool, out);
});

it("docs_gen_apply refuses bad input, unknown files and files with nothing to document as results", async () => {
  const t = app(folder({ "a.ts": SRC, "ok.ts": "/** d */\nexport const a = 1;\n", "a.md": "x" }));
  for (const input of [
    { path: "a.ts", entries: [] },
    { path: "a.ts", entries: [{ symbol: "add" }] },
    { path: "a.ts", entries: [{ symbol: "add", summary: "x", extra: 1 }] },
    { path: "a.ts", entries: [{ symbol: "nope", summary: "x" }] },
    { path: "ok.ts", entries: [{ symbol: "a", summary: "x" }] },
    { path: "a.md", entries: [{ symbol: "a", summary: "x" }] },
    { path: "../a.ts", entries: [{ symbol: "a", summary: "x" }] },
    { entries: [{ symbol: "a", summary: "x" }] },
  ]) {
    const out = await t.call("docs_gen_apply", input);
    expect(out, JSON.stringify(input)).toMatchObject({ ok: false, status: "failed", applied: 0 });
    expect(out["error"]).not.toBe("");
    validOut(applyTool, out);
  }
  expect(t.writes).toEqual([]);
});

it("the language style settings reach docs_gen_apply", async () => {
  const t = app(folder({ "m.py": "def run(path: str) -> int:\n    return 1\n" }), {
    styles: { python: "numpy" },
  });
  await t.call("docs_gen_apply", {
    path: "m.py",
    entries: [
      {
        symbol: "run",
        summary: "Runs it.",
        params: [{ name: "path", description: "Where." }],
        returns: "A code.",
      },
    ],
  });
  expect(t.read("m.py")).toBe(
    [
      "def run(path: str) -> int:",
      '    """Runs it.',
      "",
      "    Parameters",
      "    ----------",
      "    path : str",
      "        Where.",
      "",
      "    Returns",
      "    -------",
      "    int",
      "        A code.",
      '    """',
      "    return 1",
      "",
    ].join("\n"),
  );
});
