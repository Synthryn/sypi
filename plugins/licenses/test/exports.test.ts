import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MORE, pack } from "../src/exports.ts";
import { cleanup, pad, workspace } from "./fixture.ts";
import { app } from "./helpers.ts";

afterEach(cleanup);

const file = (root: string, name: string) => readFileSync(join(root, name), "utf8");

it("the notices file groups packages by license with copyright lines and each text once", async () => {
  const box = workspace();
  const tool = app(box);
  await tool.command("export notices");
  const notices = file(box.root, "THIRD_PARTY_NOTICES.md");
  expect(notices).toContain("# Third-party notices\n");
  expect(notices).toContain("This project uses 21 third-party packages");
  expect(notices).toContain("\n## MIT\n");
  expect(notices).toContain("- mit-pkg 1.0.0 — Copyright (c) 2020 Alice Example");
  expect(notices).toContain("## BSD-3-Clause");
  expect(notices).toContain("- no-field 1.0.0 — Copyright (c) 2015, Bob Example");
  expect(notices).toContain("## (none)");
  expect(notices.split("Permission is hereby granted").length - 1).toBe(1);
  expect(notices).not.toContain(MORE);
  expect(tool.writes()).toHaveLength(1);
  expect(tool.texts().join("\n")).toContain("THIRD_PARTY_NOTICES.md written in 1 approved change.");
});

it("license texts can be left out, and cut to noticeTextBytes", async () => {
  const box = workspace();
  await app(box, { noticesTexts: false }).command("export notices");
  expect(file(box.root, "THIRD_PARTY_NOTICES.md")).not.toContain("Permission is hereby granted");
  const short = workspace();
  await app(short, { noticeTextBytes: 200 }).command("export notices");
  expect(file(short.root, "THIRD_PARTY_NOTICES.md")).toContain(
    "Permission is hereby granted, free",
  );
  expect(file(short.root, "THIRD_PARTY_NOTICES.md")).not.toContain("shall be included");
});

it("the CSV has one row per package, escaped, with the verdict", async () => {
  const box = workspace();
  await app(box).press("export:csv");
  const lines = file(box.root, "licenses.csv").trimEnd().split("\n");
  expect(lines[0]).toBe("name,version,ecosystem,license,declared,status,direct,why");
  expect(lines).toHaveLength(22);
  expect(lines).toContain(
    "gpl-pkg,3.0.0,npm,GPL-3.0-only,GPL-3.0,copyleft,true,GPL-3.0-only is copyleft",
  );
  expect(lines).toContain("@scope/apache,2.1.0,npm,Apache-2.0,Apache-2.0,ok,false,");
  expect(lines).toContain("old-array,0.3.0,npm,MIT OR Apache-2.0,MIT OR Apache-2.0,ok,false,");
  expect(
    lines.some((line) => line.startsWith("none,1.0.0,npm,(none),,unknown,false,no license")),
  ).toBe(true);
});

it("a cell that looks like a formula is quoted as text, a comma as a field", async () => {
  const box = workspace();
  const dir = join(box.root, "node_modules", "=cmd");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "=cmd|calc", version: "1,0", license: "MIT" }),
  );
  await app(box).press("export:csv");
  expect(file(box.root, "licenses.csv")).toContain(`'=cmd|calc,"1,0",npm,MIT,MIT,ok,false,`);
});

it("the JSON inventory is valid, with a package URL per component", async () => {
  const box = workspace();
  await app(box).press("export:json");
  const doc = JSON.parse(file(box.root, "licenses.json")) as {
    format: string;
    generated: string;
    omitted: number;
    components: { name: string; purl: string; license: string; status: string }[];
  };
  expect(doc).toMatchObject({
    format: "licenses-inventory",
    generated: "2026-11-28T12:00:00Z",
    omitted: 0,
  });
  expect(doc.components).toHaveLength(21);
  const purls = Object.fromEntries(doc.components.map((item) => [item.name, item.purl]));
  expect(purls["@scope/apache"]).toBe("pkg:npm/%40scope/apache@2.1.0");
  expect(purls["Flask"]).toBe("pkg:pypi/flask@3.0.0");
  expect(purls["serde"]).toBe("pkg:cargo/serde@1.0.0");
  expect(purls["github.com/BurntSushi/toml"]).toBe("pkg:golang/github.com/BurntSushi/toml@v1.3.2");
});

it("a long export is written in several approved changes that join into one file", async () => {
  const box = workspace();
  const tool = app(box, { exportPartBytes: 2000, jsonFile: "out/sbom.json", exportParts: 16 });
  mkdirSync(join(box.root, "out"));
  await tool.press("export:json");
  expect(tool.writes().length).toBeGreaterThan(2);
  expect(tool.writes()[1]).toMatchObject({ oldText: MORE });
  const text = file(box.root, "out/sbom.json");
  expect(text).not.toContain(MORE);
  expect((JSON.parse(text) as { components: unknown[] }).components).toHaveLength(21);
  expect(tool.texts().join("\n")).toContain(`written in ${tool.writes().length} approved changes.`);
});

it("what does not fit in exportParts writes is counted, never silently dropped", async () => {
  const box = workspace();
  pad(box, 80);
  const tool = app(box, { exportPartBytes: 2000, exportParts: 2 });
  await tool.press("export:csv");
  const text = file(box.root, "licenses.csv");
  expect(text).toMatch(/# \d+ more rows not written \(raise exportParts\)\n$/u);
  expect(tool.texts().join("\n")).toMatch(/\d+ entries did not fit: raise exportParts\./u);
  const json = workspace();
  pad(json, 80);
  await app(json, { exportPartBytes: 2000, exportParts: 2 }).press("export:json");
  const doc = JSON.parse(file(json.root, "licenses.json")) as {
    omitted: number;
    components: unknown[];
  };
  expect(doc.omitted).toBeGreaterThan(0);
  expect(doc.omitted + doc.components.length).toBe(101);
});

it("a denied approval stops the export and the panel says what was written", async () => {
  const box = workspace();
  const tool = app(box, { exportPartBytes: 2000, exportParts: 16 }, { denyAfter: 1 });
  await tool.press("export:json");
  expect(tool.texts().join("\n")).toContain("Stopped after 1 of");
  expect(tool.texts().join("\n")).toContain(`the file ends with ${MORE}`);
  const denied = app(workspace(), {}, { denyAfter: 0 });
  await denied.press("export:csv");
  expect(denied.texts().join("\n")).toContain("Nothing was written (");
});

it("an existing file is replaced against its digest, a new one must not exist", async () => {
  const box = workspace();
  writeFileSync(join(box.root, "licenses.csv"), "old\n");
  const tool = app(box);
  await tool.press("export:csv");
  expect(file(box.root, "licenses.csv")).toContain("name,version");
  expect(tool.writes()[0]?.["expectedDigest"]).toMatch(/^[0-9a-f]{64}$/u);
  const fresh = app(workspace());
  await fresh.press("export:csv");
  expect(fresh.writes()[0]?.["expectedDigest"]).toBeNull();
});

it("file names are settings; a missing folder and nothing to export are said", async () => {
  const box = workspace();
  const tool = app(box, { csvFile: "reports/deps.csv" });
  await tool.press("export:csv");
  expect(tool.texts().join("\n")).toContain("Nothing was written (");
  mkdirSync(join(box.root, "reports"));
  await tool.press("export:csv");
  expect(file(box.root, "reports/deps.csv")).toContain("name,version");
  expect(() => file(box.root, "licenses.csv")).toThrow("ENOENT");
  const none = app(workspace(), { ecosystems: [] });
  await none.press("export:csv");
  expect(none.texts().join("\n")).toContain("There are no packages to write.");
  expect(none.writes()).toEqual([]);
});

it("pack keeps every part under the size and counts the blocks left out", () => {
  const blocks = Array.from({ length: 20 }, (_, at) => `row ${at} ${"x".repeat(300)}\n`);
  const done = pack("head\n", blocks, (omitted) => `foot ${omitted}\n`, 2000, 3);
  expect(done.parts).toHaveLength(3);
  for (const part of done.parts) expect(Buffer.byteLength(part)).toBeLessThan(2000);
  expect(done.omitted).toBeGreaterThan(0);
  expect(done.parts.at(-1)).toContain(`foot ${done.omitted}`);
  const all = pack("head\n", blocks, () => "", 2000, 99);
  expect(all.omitted).toBe(0);
  expect(all.parts.join("")).toBe(`head\n${blocks.join("")}`);
});
