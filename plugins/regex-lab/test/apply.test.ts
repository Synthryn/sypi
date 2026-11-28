import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const SOURCE = "const a = 1; // TODO fix\nconst b = 2; // TODO later\nlet c;\n";

it("uses a workspace file as the sample, shows its size, and re-reads it each time", async () => {
  const root = folder({ "src/a.ts": SOURCE });
  const t = app(root);
  await t.open("/TODO/");
  await t.type("file", "src/a.ts");
  expect(t.texts()).toContain(`src/a.ts: ${SOURCE.length} bytes.`);
  expect(t.node("matches")).toMatchObject({
    rows: [
      ["1", "16", "TODO", ""],
      ["2", "41", "TODO", ""],
    ],
  });
  writeFileSync(`${root}/src/a.ts`, "TODO\n");
  await t.press("run");
  expect((t.node("matches") as { rows: unknown[] }).rows).toHaveLength(1);
  await t.type("file", "nope.ts");
  expect(t.texts()).toContain("Nothing at nope.ts in the workspace.");
  await t.type("file", "../outside.txt");
  expect(t.texts().join("\n")).toMatch(/Nothing at|Only files inside/u);
  await t.type("file", "");
  expect(t.texts().join("\n")).not.toContain("nope.ts");
});

it("/regex file <path> names the sample", async () => {
  const t = app(folder({ "a.txt": "x1 x2" }));
  await t.open("file a.txt");
  await t.type("pattern", "x\\d");
  expect(t.node("highlight")).toMatchObject({ text: "«x1» «x2»" });
});

it("Apply writes the replaced file through an approved workspace.write bound to the file's digest", async () => {
  const t = app(folder({ "src/a.ts": SOURCE }));
  await t.open("/TODO/g file-placeholder");
  await t.type("file", "src/a.ts");
  await t.type("replacement", "DONE");
  expect(t.node("diff")).toMatchObject({
    label: "src/a.ts",
    text: expect.stringContaining("+const a = 1; // DONE fix"),
  });
  expect(t.buttons()).toContain("Apply replace to file");
  await t.press("apply");
  expect(t.writes).toHaveLength(1);
  expect(t.writes[0]).toMatchObject({
    kind: "workspace.write",
    expectedDigest: digest(SOURCE),
    newText: SOURCE.replaceAll("TODO", "DONE"),
  });
  expect(t.read("src/a.ts")).toBe(SOURCE.replaceAll("TODO", "DONE"));
  expect(t.texts()).toContain("Wrote src/a.ts: 2 replacements.");
  // the file now has nothing to replace
  expect(t.buttons()).not.toContain("Apply replace to file");
});

it("/regex apply does the same; a declined write changes nothing and says so", async () => {
  const t = app(folder({ "a.txt": "one two" }), null, undefined, false);
  await t.open("/two/ ");
  await t.type("file", "a.txt");
  await t.type("replacement", "2");
  await t.open("apply");
  expect(t.writes).toHaveLength(1);
  expect(t.read("a.txt")).toBe("one two");
  expect(t.texts().join("\n")).toContain("The write was refused (declined); nothing was changed.");
});

it("explains why Apply is not offered or refused", async () => {
  const t = app(folder({ "a.txt": "abc" }));
  await t.open("/z/ abc");
  await t.type("replacement", "y");
  await t.open("apply");
  expect(t.texts()).toContain(
    "Put a file of the workspace in the file field: the replace is written to it.",
  );
  await t.type("file", "a.txt");
  await t.open("apply");
  expect(t.texts()).toContain("The replacement changes nothing.");
});

it("does not offer Apply for a file the preview only partly read, or a result too big to write", async () => {
  const big = "a\n".repeat(2000);
  const t = app(folder({ "big.txt": big }), { sampleBytes: 1024 });
  await t.open("/a/");
  await t.type("file", "big.txt");
  await t.type("replacement", "b");
  expect(t.texts().join("\n")).toContain("only the first 1024 of 4000 bytes are read");
  expect(t.buttons()).not.toContain("Apply replace to file");
  t.nextConfig({ sampleBytes: 8192 });
  await t.press("run");
  expect(t.buttons()).toContain("Apply replace to file");
  const huge = folder({ "huge.txt": "a".repeat(20000) });
  const h = app(huge);
  await h.open("/a/");
  await h.type("file", "huge.txt");
  await h.type("replacement", "bbbbbb");
  expect(h.buttons()).not.toContain("Apply replace to file");
  await h.open("apply");
  expect(h.texts().join("\n")).toContain("over 24 KiB");
});

it("setting: applyLabel renames the apply button", async () => {
  const t = app(folder({ "a.txt": "abc" }), { applyLabel: "Write it" });
  await t.open("/b/");
  await t.type("file", "a.txt");
  await t.type("replacement", "x");
  expect(t.buttons()).toContain("Write it");
  t.nextConfig({ applyLabel: "Save changes" });
  await t.press("run");
  expect(t.buttons()).toContain("Save changes");
});

it("setting: diffContext decides how many unchanged lines surround a change", async () => {
  const text = ["1", "2", "3", "4", "5", "6", "7"].join("\n");
  const t = app(folder({ "n.txt": text }), { diffContext: 1 });
  await t.open("/4/");
  await t.type("file", "n.txt");
  await t.type("replacement", "four");
  expect(t.node("diff")).toMatchObject({ text: "@@ -3,3 +3,3 @@\n 3\n-4\n+four\n 5" });
  t.nextConfig({ diffContext: 0 });
  await t.press("run");
  expect(t.node("diff")).toMatchObject({ text: "@@ -4,1 +4,1 @@\n-4\n+four" });
});

it("setting: diffChars cuts the replace preview", async () => {
  const text = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
  const t = app(folder({ "n.txt": text }), { diffChars: 500 });
  await t.open("/line/");
  await t.type("file", "n.txt");
  await t.type("replacement", "row");
  const shown = (t.node("diff") as { text: string }).text;
  expect(shown.length).toBeLessThan(540);
  expect(shown).toContain("the preview is cut");
});

it("rejects settings it does not know or that are out of range", async () => {
  for (const bad of [
    { timeoutMs: 5 },
    { surprise: 1 },
    { defaultFlags: "gg" },
    { markOpen: "123456789" },
    { library: [{ name: "x", pattern: "(" }] },
    { library: [{ pattern: "a" }] },
  ]) {
    const t = app(folder(), bad);
    await expect(t.open("a")).rejects.toThrow(/Invalid regex-lab configuration/u);
  }
});
