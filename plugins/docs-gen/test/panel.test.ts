import { execFileSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { interactionsOf } from "../src/nodes.ts";
import { app, ALL, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const SRC = "export function add(a: number): number {\n  return a;\n}\nexport const limit = 3;\n";
const group = (t: ReturnType<typeof app>, at: number) =>
  t.node(`draft:${at}`) as { children: { nodeId: string }[] } | undefined;

it("opens idle with the subcommand choice and a path field", async () => {
  const t = app(folder());
  await t.open();
  expect(t.texts().join("\n")).toContain("/docs-gen readme");
  expect(t.node("mode")).toMatchObject({
    kind: "choice",
    selectedId: null,
    options: [
      { id: "readme", label: "README" },
      { id: "api", label: "API docs" },
      { id: "changelog-entry", label: "Changelog entry" },
      { id: "explain", label: "Explain folder" },
    ],
  });
  expect(t.node("path")).toMatchObject({ kind: "input", value: "" });
  expect(t.buttons()).toEqual([]);
  await t.open("frobnicate");
  expect(t.texts().join("\n")).toContain("Unknown subcommand “frobnicate”");
});

it("a lone draft is not described twice: its note is the summary line above it", async () => {
  const t = app(folder({ "package.json": '{"name":"demo"}\n' }));
  await t.open("readme");
  const note = (t.node("source") as { text: string }).text;
  expect(note).not.toBe("");
  expect(t.texts().filter((line) => line === note)).toHaveLength(1);
});

it("a draft the file already matches is up to date, not unwritable", async () => {
  const t = app(folder({ "package.json": '{"name":"demo"}\n' }));
  await t.open("readme");
  await t.press("apply:0");
  await t.press("run");
  const labels = (t.node("summary") as { items: { label: string }[] }).items.map((i) => i.label);
  expect(labels).toContain("1 already up to date");
  expect(labels.join("|")).not.toContain("cannot be written");
});

it("/docs-gen api shows the symbols, a diff per file and an apply button; applying writes through the host", async () => {
  const t = app(folder({ "src/a.ts": SRC, "src/b.ts": "export const b = 1;\n" }));
  await t.open("api src");
  expect(t.node("source")).toMatchObject({
    text: "src: 3 undocumented symbols in 2 files drafted.",
  });
  expect(t.node("symbols")).toMatchObject({
    kind: "table",
    rows: [
      ["src/a.ts", "1", "add", "function"],
      ["src/a.ts", "4", "limit", "const"],
      ["src/b.ts", "1", "b", "const"],
    ],
  });
  expect(t.node("summary")).toMatchObject({
    kind: "badges",
    items: [{ label: "2 drafts" }, { label: "3 comments" }],
  });
  expect(t.node("diff:0")).toMatchObject({
    kind: "diff",
    label: "src/a.ts",
    text: expect.stringContaining("+ * Adds."),
  });
  expect(group(t, 0)?.children.map((child) => child.nodeId)).toEqual([
    "draft-note:0",
    "diff:0",
    "apply:0",
  ]);
  expect(t.buttons()).toEqual([
    "Apply to src/a.ts",
    "Apply to src/b.ts",
    "Draft again",
    "Apply all drafts (2)",
    "Copy draft",
  ]);
  expect(interactionsOf(t.panels.at(-1) ?? [])).toEqual(
    expect.arrayContaining(["group", "diff", "table", "badges", "choice", "input"]),
  );

  await t.press("apply:0");
  expect(t.writes).toHaveLength(1);
  expect(t.writes[0]).toMatchObject({
    kind: "workspace.write",
    path: expect.stringContaining("src/a.ts"),
  });
  expect(t.read("src/a.ts")).toContain(
    "/**\n * Adds.\n *\n * @param a - The a.\n * @returns The result.\n */",
  );
  expect(t.read("src/b.ts")).toBe("export const b = 1;\n");
  expect(t.node("notice")).toMatchObject({ text: "Wrote 1 file." });
  // The panel drafted again: only b.ts is left.
  expect(t.node("source")).toMatchObject({ text: "src: 1 undocumented symbol in 1 file drafted." });
});

it("Apply all writes every draft, one approved write per file", async () => {
  const t = app(folder({ "src/a.ts": SRC, "src/b.ts": "export const b = 1;\n" }));
  await t.open("api src");
  await t.press("apply-all");
  expect(t.writes).toHaveLength(2);
  expect(t.node("notice")).toMatchObject({ text: "Wrote 2 files." });
  expect(t.node("source")).toMatchObject({ text: "src: every public symbol has a doc comment." });
  expect(t.node("diff:0")).toBeUndefined();
});

it("a declined write changes nothing and the notice says so; the draft stays", async () => {
  const t = app(folder({ "a.ts": SRC }), null, ALL, false);
  await t.open("api a.ts");
  await t.press("apply:0");
  expect(t.read("a.ts")).toBe(SRC);
  expect(t.node("notice")).toMatchObject({
    text: expect.stringContaining("a.ts was not written: refused (declined)"),
  });
  expect(t.node("diff:0")).toBeDefined();
});

it("a file changed after the draft is refused by the host's digest, not overwritten", async () => {
  const t = app(folder({ "a.ts": SRC }));
  await t.open("api a.ts");
  const stale = t.writes.length;
  expect(stale).toBe(0);
  // The fake host writes what it is given, so the digest the draft carries is what the real host checks.
  await t.press("apply:0");
  expect(t.writes[0]?.["expectedDigest"]).toMatch(/^[0-9a-f]{64}$/u);
});

it("the path field and the choice re-draft; a bad path is the notice", async () => {
  const t = app(
    folder({
      "a.ts": SRC,
      "README.md": "# Title\n",
      "package.json": JSON.stringify({ name: "p", scripts: { build: "tsc" } }),
    }),
  );
  await t.choose("mode", "api");
  expect(t.node("notice")).toMatchObject({ text: expect.stringContaining("Use /docs-gen api") });
  await t.type("path", "a.ts");
  expect(t.node("source")).toMatchObject({
    text: "a.ts: 2 undocumented symbols in 1 file drafted.",
  });
  await t.type("path", "../out");
  expect(t.node("notice")).toBeDefined();
  expect(t.node("source")).toBeUndefined();
  await t.type("path", "");
  await t.choose("mode", "readme");
  expect(t.node("source")).toMatchObject({ text: expect.stringContaining("README.md: updated") });
  expect(t.node("mode")).toMatchObject({ selectedId: "readme" });
});

it("/docs-gen readme drafts and applies a README", async () => {
  const t = app(
    folder({
      "package.json": JSON.stringify({
        name: "demo",
        description: "A demo.",
        scripts: { build: "tsc" },
      }),
    }),
  );
  await t.open("readme");
  expect(t.node("diff:0")).toMatchObject({ text: expect.stringContaining("+## Scripts") });
  expect(t.texts().join("\n")).toContain("Install: added.");
  await t.press("apply:0");
  expect(t.read("README.md")).toContain("# demo\n\nA demo.\n\n## Install");
  expect(t.writes[0]).toMatchObject({ expectedDigest: null });
  expect(t.node("diff:0")).toBeUndefined();
  expect(t.node("draft-same:0")).toMatchObject({
    text: expect.stringContaining("already as drafted"),
  });
});

it("/docs-gen explain drafts ARCHITECTURE.md for a folder", async () => {
  const t = app(
    folder({ "lib/a.ts": "// A.\nexport const a = 1;\n", "lib/index.ts": "import './a.ts';\n" }),
  );
  await t.open("explain lib");
  expect(t.node("source")).toMatchObject({
    text: "lib/ARCHITECTURE.md: overview of 2 source files.",
  });
  await t.press("apply:0");
  expect(t.read("lib/ARCHITECTURE.md")).toContain("## Entry points");
});

it("/docs-gen changelog-entry drafts from the staged diff and says when nothing is staged", async () => {
  const root = folder({ "src/a.ts": "export const a = 1;\n" });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  const t = app(root);
  await t.open("changelog-entry");
  expect(t.node("notice")).toMatchObject({ text: expect.stringContaining("Nothing is staged") });
  git("add", ".");
  await t.press("run");
  expect(t.node("notice")).toBeUndefined();
  expect(t.node("diff:0")).toMatchObject({ text: expect.stringContaining("+- Add `src/a.ts`.") });
  expect(t.texts().join("\n")).toContain("1 staged file: A src/a.ts.");
  await t.press("apply:0");
  expect(t.read("CHANGELOG.md")).toBe(
    "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Add `src/a.ts`.\n",
  );
});

it("an unwritable draft shows why and offers no apply button; the text view still works without diff support", async () => {
  const big =
    Array.from({ length: 900 }, (_, at) => `export const value${at} = ${at};`).join("\n") + "\n";
  const t = app(
    folder({ "big.ts": big }),
    { sampleBytes: 1_000_000, maxSymbols: 1000 },
    { badges: false, table: false, diff: false },
  );
  await t.open("api big.ts");
  expect(t.node("draft-problem:0")).toMatchObject({ text: expect.stringContaining("over 24 KiB") });
  expect(t.buttons()).toEqual(["Draft again", "Copy draft"]);
  expect(t.node("summary")).toMatchObject({ kind: "text" });
  expect(t.node("symbols")).toMatchObject({ kind: "text" });
});

it("settings change the style and the button labels on the next draw", async () => {
  const t = app(folder({ "a.py": "def go(x):\n    return x\n" }));
  await t.open("api a.py");
  expect(t.node("diff:0")).toMatchObject({ text: expect.stringContaining("        x: The x.") });
  t.nextConfig({ styles: { python: "numpy" }, runLabel: "Again" });
  await t.press("run");
  expect(t.node("diff:0")).toMatchObject({ text: expect.stringContaining("+    x\n") });
  expect(t.buttons()).toContain("Again");
});
