import { afterEach, expect, it } from "vitest";
import { interactionsOf } from "../src/nodes.ts";
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const ISO = String.raw`(?<year>\d{4})-(\d\d)`;

it("opens empty with the library, then follows the pattern and sample typed into it", async () => {
  const t = app(folder());
  await t.open();
  expect(t.texts().join("\n")).toContain("Type a pattern to see what it matches.");
  expect(t.node("library")).toMatchObject({ kind: "choice", selectedId: null });
  await t.type("pattern", ISO);
  await t.type("sample", "from 2026-11 to 1999-01");
  expect(t.node("highlight")).toMatchObject({ text: "from «2026-11» to «1999-01»" });
  expect(t.node("matches")).toMatchObject({
    kind: "table",
    columns: [{ label: "#" }, { label: "Index" }, { label: "Match" }, { label: "Groups" }],
    rows: [
      ["1", "5", "2026-11", "year: 2026 · 2: 11"],
      ["2", "16", "1999-01", "year: 1999 · 2: 01"],
    ],
  });
  expect(t.node("summary")).toMatchObject({
    kind: "badges",
    items: [
      { label: "2 matches", tone: "success" },
      { label: expect.stringMatching(/^\d+ ms$/u), tone: "neutral" },
    ],
  });
});

it("explains the pattern token by token, indented by group", async () => {
  const t = app(folder());
  await t.open("^(\\d+)$");
  expect(t.node("tokens")).toMatchObject({
    kind: "table",
    columns: [{ label: "Token" }, { label: "Meaning" }],
    rows: [
      ["^", "the start of the input"],
      ["(", "start of capture group 1"],
      ["· \\d", "a digit (0-9)"],
      ["· +", expect.stringContaining("one or more times")],
      [")", "end of the capture group 1"],
      ["$", "the end of the input"],
    ],
  });
});

it("shows a syntax error instead of results", async () => {
  const t = app(folder());
  await t.open("(");
  expect(t.node("summary")).toMatchObject({ items: [{ label: "Not valid", tone: "danger" }] });
  expect(t.node("error")).toMatchObject({
    text: expect.stringContaining("Invalid regular expression"),
  });
  expect(t.node("matches")).toBeUndefined();
  expect(t.node("tokens")).toBeUndefined();
});

it("/regex /pattern/flags <sample> sets all three, and understands slashes inside a class or escaped", async () => {
  const t = app(folder());
  await t.open("/a[/]b\\/c/gi xA/B/c x");
  expect(t.node("pattern")).toMatchObject({ value: "a[/]b\\/c" });
  expect(t.node("flags")).toMatchObject({ value: "gi" });
  expect(t.node("sample")).toMatchObject({ value: "xA/B/c x" });
  expect(t.node("highlight")).toMatchObject({ text: "x«A/B/c» x" });
  await t.open("/x/gq");
  expect(t.texts()).toContain("Unknown flag “q”; use dgimsuvy.");
});

it("shows a typed sample with new lines in a multi-line field", async () => {
  const t = app(folder());
  await t.open("/^b/m a\\nb\\tc");
  expect(t.node("highlight")).toMatchObject({ text: "a\n«b»\tc" });
  expect(t.node("sample")).toMatchObject({ multiline: true, rows: 6, value: "a\nb\tc" });
  await t.type("sample", "x\ny");
  expect(t.node("highlight")).toMatchObject({ text: "x\ny" });
  await t.type("sample", "x".repeat(4100));
  expect(t.texts().join("\n")).toContain("too long for the field");
});

it("a library choice loads its pattern and flags, and /regex lib finds one by name", async () => {
  const t = app(folder());
  await t.open();
  await t.choose("library", "lib:0");
  expect(t.node("pattern")).toMatchObject({ value: expect.stringContaining("@") });
  expect(t.node("library")).toMatchObject({ selectedId: "lib:0" });
  expect(t.texts()).toContain("Loaded “Email address”.");
  await t.open("lib uuid");
  expect(t.node("flags")).toMatchObject({ value: "gi" });
  expect(t.node("library")).toMatchObject({ selectedId: "lib:6" });
  await t.open("lib nothing-like-it");
  expect(t.texts().join("\n")).toContain("No library pattern “nothing-like-it”.");
});

it("setting: builtinLibrary hides the built-in patterns and library adds your own", async () => {
  const t = app(folder(), {
    builtinLibrary: false,
    library: [
      { name: "Ticket", pattern: String.raw`[A-Z]+-\d+`, flags: "g", description: "ABC-12" },
    ],
  });
  await t.open();
  expect(t.node("library")).toMatchObject({
    options: [{ id: "lib:0", label: "Ticket  ·  ABC-12" }],
  });
  await t.choose("library", "lib:0");
  await t.type("sample", "fix PLAT-42 and OPS-7");
  expect(t.node("highlight")).toMatchObject({ text: "fix «PLAT-42» and «OPS-7»" });
  t.nextConfig({});
  await t.press("run");
  expect((t.node("library") as { options: unknown[] }).options.length).toBeGreaterThan(10);
});

it("setting: markOpen and markClose change the highlight", async () => {
  const t = app(folder(), { markOpen: "<<", markClose: ">>" });
  await t.open("/b/ abc");
  expect(t.node("highlight")).toMatchObject({ text: "a<<b>>c" });
  t.nextConfig({ markOpen: "[", markClose: "]" });
  await t.press("run");
  expect(t.node("highlight")).toMatchObject({ text: "a[b]c" });
});

it("setting: previewChars cuts the highlighted preview", async () => {
  const t = app(folder(), { previewChars: 100 });
  await t.open(`/b/ ${"a".repeat(150)}b`);
  expect(t.node("highlight")).toMatchObject({ text: `${"a".repeat(100)}…` });
  t.nextConfig({ previewChars: 200 });
  await t.press("run");
  expect(t.node("highlight")).toMatchObject({ text: `${"a".repeat(150)}«b»` });
});

it("setting: tableRows limits the matches table and says how many are not listed", async () => {
  const t = app(folder(), { tableRows: 2 });
  await t.open("/a/ aaaaa");
  expect((t.node("matches") as { rows: unknown[] }).rows).toHaveLength(2);
  expect(t.node("more")).toMatchObject({
    text: expect.stringContaining("3 more matches not listed"),
  });
  t.nextConfig({ tableRows: 5 });
  await t.press("run");
  expect((t.node("matches") as { rows: unknown[] }).rows).toHaveLength(5);
  expect(t.node("more")).toBeUndefined();
});

it("setting: showGroups drops the Groups column; showExplanation hides the token table", async () => {
  const t = app(folder(), { showGroups: false, showExplanation: false });
  await t.open("/(a)/ a");
  expect(t.node("matches")).toMatchObject({ columns: [{}, {}, { label: "Match" }] });
  expect(t.node("tokens")).toBeUndefined();
  t.nextConfig({});
  await t.press("run");
  expect((t.node("matches") as { columns: unknown[] }).columns).toHaveLength(4);
  expect(t.node("tokens")).toBeDefined();
});

it("setting: forceGlobal lists every match without g, and says it added g", async () => {
  const t = app(folder());
  await t.open("/a/ aaa");
  await t.type("flags", "");
  expect((t.node("matches") as { rows: unknown[] }).rows).toHaveLength(3);
  expect(t.node("summary")).toMatchObject({
    items: expect.arrayContaining([{ label: "g added", tone: "info" }]),
  });
  t.nextConfig({ forceGlobal: false });
  await t.press("run");
  expect((t.node("matches") as { rows: unknown[] }).rows).toHaveLength(1);
});

it("setting: defaultFlags starts a session with those flags", async () => {
  const t = app(folder(), { defaultFlags: "gi" });
  await t.open("abc");
  expect(t.node("flags")).toMatchObject({ value: "gi" });
});

it("warns about a pattern that can backtrack without end; riskWarning turns the warning off", async () => {
  const t = app(folder(), { timeoutMs: 100 });
  await t.open(`/^(a+)+$/ ${"a".repeat(50)}!`);
  expect(t.node("summary")).toMatchObject({
    items: expect.arrayContaining([
      { label: "Timed out", tone: "danger" },
      { label: "ReDoS risk: high", tone: "danger" },
    ]),
  });
  expect(t.texts().join("\n")).toContain("Warning (high): Nested repeat at 1");
  expect(t.node("error")).toMatchObject({ text: expect.stringContaining("Stopped after 100 ms") });
  t.nextConfig({ riskWarning: false, timeoutMs: 100 });
  await t.press("run");
  expect(t.texts().join("\n")).not.toContain("Warning (high)");
  expect(JSON.stringify(t.node("summary"))).not.toContain("ReDoS");
});

it("setting: timeoutMs decides how long a run may take", async () => {
  const slow = `/^(a+)+$/ ${"a".repeat(50)}!`;
  const t = app(folder(), { timeoutMs: 100 });
  await t.open(slow);
  expect(t.node("error")).toMatchObject({ text: expect.stringContaining("after 100 ms") });
  t.nextConfig({ timeoutMs: 300 });
  await t.press("run");
  expect(t.node("error")).toMatchObject({ text: expect.stringContaining("after 300 ms") });
});

it("setting: labels rename the run and copy buttons, and the copy button carries the regex", async () => {
  const t = app(folder(), { runLabel: "Go", copyLabel: "Take it" });
  await t.open("/a+/gi aaa");
  expect(t.buttons()).toEqual(expect.arrayContaining(["Go", "Take it"]));
  expect(t.node("payload:regex")).toMatchObject({ text: "/a+/gi" });
  expect(t.node("client:copy:payload:regex")).toMatchObject({ kind: "button", label: "Take it" });
});

it("previews a replace as a diff, and as plain text where the client draws no diff", async () => {
  const t = app(folder());
  await t.open("/(\\w+)@(\\w+)/ ada@x");
  expect(t.node("diff")).toBeUndefined();
  await t.type("replacement", "$2 at $1");
  expect(t.node("diff")).toMatchObject({
    kind: "diff",
    label: "sample",
    text: "@@ -1,1 +1,1 @@\n-ada@x\n+x at ada",
  });
  expect(t.buttons()).not.toContain("Apply replace to file");
  await t.type("replacement", "ada@x");
  expect(t.texts()).toContain("This replacement changes nothing.");

  const plain = app(folder(), null, { badges: false, table: false, diff: false });
  await plain.open("/(\\w+)@(\\w+)/ ada@x");
  await plain.type("replacement", "[$1]");
  expect(plain.node("diff")).toMatchObject({
    kind: "text",
    text: "sample\n@@ -1,1 +1,1 @@\n-ada@x\n+[ada]",
  });
  expect(plain.node("matches")).toMatchObject({
    kind: "text",
    text: expect.stringContaining("ada@x"),
  });
  expect(plain.node("summary")).toMatchObject({
    kind: "text",
    text: expect.stringContaining("1 match"),
  });
});

it("an empty replacement field means no preview; the button removes the matches", async () => {
  const t = app(folder());
  await t.open("/b/ abc");
  await t.press("replace-empty");
  expect(t.node("diff")).toMatchObject({ text: "@@ -1,1 +1,1 @@\n-abc\n+ac" });
  expect(t.buttons()).not.toContain("Replace with nothing");
});

it("a panel tree names exactly the kinds it uses, with unique ids", async () => {
  const t = app(folder());
  await t.open("/(a)/ a");
  await t.type("replacement", "b");
  const nodes = t.panels.at(-1) ?? [];
  const ids = t.nodes().map((node) => node.nodeId);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.length).toBeLessThan(128);
  expect(interactionsOf(nodes)).toEqual(
    expect.arrayContaining([
      "group",
      "text",
      "button",
      "input",
      "choice",
      "badges",
      "table",
      "diff",
    ]),
  );
});
