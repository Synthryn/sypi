import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { present } from "../src/present.ts";

let root = "";
const lines = (count: number) => Array.from({ length: count }, (_, at) => `line ${String(at + 1)}`);
const file = (name: string) => join(root, name);
const range = (line: number, from: number, to: number) => ({
  start: { line, character: from },
  end: { line, character: to },
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-present-")));
  writeFileSync(file("a.ts"), `${lines(12).join("\n")}\n`);
  writeFileSync(file("b.ts"), "const x = 1;\nconst y = x;\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("groups language-server diagnostics by file with a severity chip and the line", () => {
  const out = present(
    "diagnostics",
    {},
    {
      items: [
        {
          uri: pathToFileURL(file("b.ts")).href,
          items: [{ range: range(1, 0, 1), severity: 2, code: "W1", message: "careful" }],
        },
        {
          uri: pathToFileURL(file("a.ts")).href,
          items: [
            { range: range(4, 0, 1), severity: 1, code: 7, message: "first\nsecond" },
            { range: range(2, 0, 1), severity: 1, message: "bad" },
          ],
        },
      ],
    },
    root,
  );
  expect(out).toMatchObject({
    type: "diagnostics",
    summary: "2 errors, 1 warning in 2 files",
    count: 3,
    rows: [
      ["a.ts", "3", "✗ error", "bad"],
      ["", "5", "✗ error", "7 first second"],
      ["b.ts", "2", "⚠ warning", "W1 careful"],
    ],
  });
});

it("reports a clean workspace and counts diagnostics past the row cap", () => {
  expect(present("diagnostics", {}, [], root)).toMatchObject({
    summary: "No diagnostics",
    count: 0,
    rows: [],
  });
  const many = Array.from({ length: 130 }, (_, at) => ({
    file: file("a.ts"),
    start: at,
    code: 1,
    category: "Warning",
    message: "m",
  }));
  const out = present("diagnostics", {}, many, root);
  expect(out).toMatchObject({ count: 130, truncated: true });
  expect(out["rows"]).toHaveLength(100);
});

it("draws locations as path and line with the code there, and says when there are none", () => {
  const out = present(
    "references",
    { language: "rust" },
    [
      { uri: pathToFileURL(file("b.ts")).href, range: range(1, 10, 11) },
      { fileName: file("a.ts"), textSpan: { start: 7, length: 6 } },
    ],
    root,
  );
  expect(out).toMatchObject({
    language: "rust",
    count: 2,
    files: 2,
    matches: [
      { path: "b.ts", startLine: 2, text: "const y = x;" },
      { path: "a.ts", startLine: 2, text: "line 2" },
    ],
  });
  expect(present("definition", {}, [], root)).toMatchObject({
    count: 0,
    message: "No definition found",
  });
});

it("cuts a long definition body to a short snippet", () => {
  const out = present(
    "definition",
    {},
    [
      {
        fileName: file("a.ts"),
        textSpan: { start: 0, length: 4 },
        contextSpan: { start: 0, length: 80 },
      },
    ],
    root,
  );
  const [match] = out["matches"] as { startLine: number; endLine: number; text: string }[];
  expect(match?.text.split("\n")).toHaveLength(10);
  expect(match?.endLine).toBeGreaterThan(10);
});

it("shows as many definition lines as snippetLines allows", () => {
  const raw = [
    {
      fileName: file("a.ts"),
      textSpan: { start: 0, length: 4 },
      contextSpan: { start: 0, length: 80 },
    },
  ];
  const out = present("definition", {}, raw, root, 3);
  const [match] = out["matches"] as { text: string }[];
  expect(match?.text.split("\n")).toHaveLength(3);
});

it("lists symbols as a tree: file, containing symbol, symbol", () => {
  const out = present(
    "symbols",
    {},
    [
      {
        name: "Box",
        kind: "class",
        fileName: file("a.ts"),
        textSpan: { start: 0, length: 3 },
        containerName: "",
      },
      {
        name: "open",
        kind: "method",
        fileName: file("a.ts"),
        textSpan: { start: 7, length: 3 },
        containerName: "Box",
      },
      {
        name: "go",
        kind: 12,
        location: { uri: pathToFileURL(file("b.ts")).href, range: range(1, 0, 2) },
      },
    ],
    root,
  );
  expect(out).toMatchObject({
    type: "symbols",
    count: 3,
    entries: [
      { path: "a.ts/Box (class:1)", dir: true },
      { path: "a.ts/Box (class:1)/open (method:2)", dir: false },
      { path: "b.ts/go (function:2)", dir: false },
    ],
  });
});

it("proposes a rename as a diff plus exact edits, from a language server", () => {
  const out = present(
    "rename",
    { name: "z" },
    {
      changes: {
        [pathToFileURL(file("b.ts")).href]: [
          { range: range(1, 10, 11), newText: "z" },
          { range: range(0, 6, 7), newText: "z" },
        ],
      },
    },
    root,
  );
  expect(out).toMatchObject({
    type: "rename",
    summary: "Rename x → z: 2 edits in 1 file",
    count: 2,
    edits: [
      { path: "b.ts", start: 6, length: 1, oldText: "x", newText: "z" },
      { path: "b.ts", start: 23, length: 1, oldText: "x", newText: "z" },
    ],
  });
  expect(out["text"]).toBe(
    [
      "diff --git a/b.ts b/b.ts",
      "--- a/b.ts",
      "+++ b/b.ts",
      "@@ -1,2 +1,2 @@",
      "-const x = 1;",
      "-const y = x;",
      "+const z = 1;",
      "+const y = z;",
    ].join("\n"),
  );
});

it("starts a new hunk for distant edits and numbers the second by the first's shift", () => {
  const out = present(
    "ast-edit",
    { refactor: "r", action: "a" },
    [
      { file: file("a.ts"), start: 0, length: 6, oldText: "line 1", newText: "one\ntwo" },
      { file: file("a.ts"), start: 84, length: 2, oldText: "12", newText: "twelve" },
    ],
    root,
  );
  const hunks = String(out["text"])
    .split("\n")
    .filter((row) => row.startsWith("@@"));
  expect(hunks).toEqual(["@@ -1,3 +1,4 @@", "@@ -10,3 +11,3 @@"]);
  expect(out).toMatchObject({ type: "refactor", summary: "r/a: 2 edits in 1 file" });
});

it("lists only applicable refactors as a table", () => {
  expect(
    present(
      "ast-edit",
      {},
      [
        {
          name: "Extract",
          description: "x",
          actions: [
            { name: "constant_scope_0", description: "Extract to constant" },
            { name: "function_scope_0", description: "Nope", notApplicableReason: "no" },
          ],
        },
      ],
      root,
    ),
  ).toMatchObject({
    type: "refactors",
    count: 1,
    rows: [["Extract", "constant_scope_0", "Extract to constant"]],
  });
});

it("refuses a language-server edit that is not a text edit", () => {
  expect(() =>
    present("rename", { name: "n" }, { documentChanges: [{ kind: "rename" }] }, root),
  ).toThrow("Unsupported file operation");
});

it("fails instead of shortening the edits of an oversized rename", () => {
  const big = "y".repeat(5000);
  writeFileSync(file("c.ts"), "x".repeat(10));
  const edits = Array.from({ length: 6 }, () => ({
    file: file("c.ts"),
    start: 0,
    length: 1,
    oldText: "x",
    newText: big,
  }));
  expect(() => present("rename", { name: "n" }, edits, root)).toThrow("narrow the request");
});
