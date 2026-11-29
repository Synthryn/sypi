import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { isPublicClientNode } from "sypi/sdk/protocol";
import { interactionsOf, tableNode } from "../src/nodes.ts";
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const DOC = "# Title\n\nThis is is a very fast tool. In order to run it, type the command.\n";
const rowsOf = (t: ReturnType<typeof app>) => (t.node("findings") as { rows: string[][] }).rows;
const ruleOf = (row: string[]) => row[2]?.split(":")[0];

it("opens idle without a reply, then checks the last assistant reply", async () => {
  const t = app(folder());
  await t.open();
  expect(t.texts().join("\n")).toContain("No assistant reply has been seen");
  expect(t.texts().join("\n")).toContain("Nothing checked yet");
  expect(t.node("findings")).toBeUndefined();
  t.reply("The report was written. It is very good good.");
  await t.open();
  expect(t.node("source")).toMatchObject({ text: expect.stringContaining("Last reply") });
  expect(rowsOf(t).map((row) => ruleOf(row))).toEqual(["passive", "weasel", "repeated-word"]);
});

it("shows severity icons, line numbers and the suggestion per finding", async () => {
  const t = app(folder({ "README.md": DOC }));
  await t.open("file README.md");
  expect(t.node("findings")).toMatchObject({
    kind: "table",
    columns: [{ label: " " }, { label: "Line" }, { label: "Finding" }],
  });
  expect(rowsOf(t).map((row) => [row[0], row[1], ruleOf(row), row[2]?.split(" → ")[1]])).toEqual([
    ["✖", "3:6", "repeated-word", "(remove)"],
    ["▲", "3:14", "weasel", "(remove)"],
    ["●", "3:30", "wordy", "To"],
  ]);
  expect(t.node("summary")).toMatchObject({
    kind: "badges",
    items: [
      { label: "✖ 1 error", tone: "danger" },
      { label: "▲ 1 warning", tone: "warning" },
      { label: "● 1 note", tone: "info" },
      { label: "16 words", tone: "neutral" },
    ],
  });
  expect(t.buttons()).toContain("Apply all suggestions (3)");
  expect(t.node("payload:report")).toMatchObject({
    text: expect.stringContaining("✖ README.md:3:6 [repeated-word]"),
  });
  expect(interactionsOf(t.panels.at(-1) ?? [])).toEqual(
    expect.arrayContaining(["table", "badges", "choice"]),
  );
});

it("a bare path opens the file; other words are checked as a pasted selection", async () => {
  const t = app(folder({ "a.md": "Fine text here." }));
  await t.open("a.md");
  expect(t.node("source")).toMatchObject({ text: "a.md: 15 bytes." });
  expect(t.node("summary")).toMatchObject({
    items: [{ label: "No findings", tone: "success" }, { label: "3 words" }],
  });
  await t.open("It was clearly clearly seen.");
  expect(t.node("source")).toMatchObject({ text: expect.stringContaining("Selection") });
  expect(rowsOf(t).map((row) => ruleOf(row))).toEqual(["repeated-word", "weasel", "weasel"]);
});

it("typing into the file and text fields switches the source and re-checks", async () => {
  const t = app(folder({ "a.md": "Plain. Plain." }));
  await t.open("text ok ok");
  expect(rowsOf(t)).toHaveLength(1);
  await t.type("file", "a.md");
  expect(t.node("summary")).toMatchObject({
    items: [{ label: "No findings" }, { label: "2 words" }],
  });
  await t.type("file", "missing.md");
  expect(t.texts().join("\n")).toContain("Nothing at missing.md in the workspace.");
  expect(t.node("findings")).toBeUndefined();
  await t.type("text", "the the");
  expect(rowsOf(t)).toHaveLength(1);
  expect(t.buttons().join()).not.toContain("Apply all");
  expect(t.texts().join("\n")).toContain("Suggestions can be applied to a workspace file");
});

it("applies one picked suggestion through an approved workspace.write bound to the digest", async () => {
  const t = app(folder({ "README.md": DOC }));
  await t.open("file README.md");
  const fix = t.node("fix") as { options: { id: string; label: string }[] };
  expect(fix.options.map((option) => option.label)).toEqual([
    "3:6  ·  is is → (remove)",
    "3:14  ·  very → (remove)",
    "3:30  ·  In order to → To",
  ]);
  await t.choose("fix", fix.options[0]?.id ?? "");
  expect(t.writes).toHaveLength(1);
  expect(t.writes[0]).toMatchObject({
    kind: "workspace.write",
    expectedDigest: digest(DOC),
    newText: DOC.replace("is is", "is"),
  });
  expect(t.read("README.md")).toBe(DOC.replace("is is", "is"));
  expect(t.texts()).toContain("Wrote README.md: 1 suggestion applied.");
  expect(rowsOf(t)).toHaveLength(2);
});

it("Apply all writes every suggestion; a declined write changes nothing and says so", async () => {
  const declined = app(folder({ "a.md": DOC }), null, undefined, false);
  await declined.open("a.md");
  await declined.press("apply-all");
  expect(declined.read("a.md")).toBe(DOC);
  expect(declined.texts().join("\n")).toContain(
    "The write was refused (declined); nothing was changed.",
  );
  const t = app(folder({ "a.md": DOC }));
  await t.open("a.md");
  await t.press("apply-all");
  expect(t.read("a.md")).toBe("# Title\n\nThis is a fast tool. To run it, type the command.\n");
  expect(t.texts()).toContain("Wrote a.md: 3 suggestions applied.");
  expect(t.node("findings")).toBeUndefined();
});

it("does not offer apply for a partly read file; a stale pick says to check again", async () => {
  const big = "the the\n".repeat(400);
  const t = app(folder({ "big.md": big }), { sampleBytes: 1024 });
  await t.open("big.md");
  expect(t.texts().join("\n")).toContain("only the first 1024 of 3200 bytes are read");
  expect(t.node("fix")).toBeUndefined();
  expect(t.texts().join("\n")).toContain("larger than the bytes read");
  const s = app(folder({ "a.md": "the the" }));
  await s.open("a.md");
  await s.choose("fix", "fix:99:weasel");
  expect(s.texts().join("\n")).toContain("The text changed since the panel was drawn");
  expect(s.writes).toHaveLength(0);
});

it("settings: rules, labels, tableRows and the glossary and dictionary files shape the panel", async () => {
  const files = {
    "a.md": "Log in to the cluser. Then teh tool is fine.",
    ".sypi/prose-glossary.json": JSON.stringify({ "sign in": ["log in", "login"] }),
    ".sypi/prose-dictionary.txt": "# ours\ncluser\n",
  };
  const t = app(folder(files), { rules: ["terminology", "spelling"], runLabel: "Again" });
  await t.open("a.md");
  expect(rowsOf(t).map((row) => row[2])).toEqual([
    "terminology: Use “sign in” instead of “Log in” (project glossary). → Sign in",
    expect.stringMatching(/^spelling: Unknown word “teh”\. Did you mean .*“the”/u),
  ]);
  expect(t.buttons()).toContain("Again");
  expect(t.texts().join("\n")).toContain("Rules: terminology, spelling");
  t.nextConfig({ rules: ["weasel"], tableRows: 1 });
  await t.press("run");
  expect(t.node("findings")).toBeUndefined();
  t.nextConfig({ rules: ["terminology"], glossaryPath: "nope.json" });
  await t.press("run");
  expect(t.texts().join("\n")).toContain("Nothing at nope.json in the workspace.");
});

it("an unusable glossary is a note, not a failure", async () => {
  const t = app(folder({ "a.md": "Hello there.", ".sypi/prose-glossary.json": "[1]" }));
  await t.open("a.md");
  expect(t.texts().join("\n")).toContain("is not a usable glossary");
});

it("without table and badge support the panel falls back to aligned text", async () => {
  const t = app(folder({ "a.md": "the the" }), null, { badges: false, table: false, diff: false });
  await t.open("a.md");
  expect(t.node("findings")).toMatchObject({
    kind: "text",
    text: expect.stringContaining("repeated-word"),
  });
  expect(t.node("summary")).toMatchObject({ kind: "text" });
});

it("rejects settings it does not know", async () => {
  const t = app(folder(), { surprise: 1 });
  await expect(t.open("a")).rejects.toThrow(/Invalid prose-lint configuration/u);
});

it("trims a table the host would refuse for size, keeping the first rows", () => {
  const rows = Array.from({ length: 64 }, (_, at) => [String(at), "x".repeat(300)]);
  const node = tableNode("t", ["#", "Text"], rows, { table: true, badges: true, diff: true });
  expect(isPublicClientNode(node)).toBe(true);
  expect(node.kind === "table" && node.rows[0]?.[0]).toBe("0");
  expect(JSON.stringify(node).length).toBeLessThan(16384);
});
