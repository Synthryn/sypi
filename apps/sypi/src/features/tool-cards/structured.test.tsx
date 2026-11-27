import { afterEach, describe, expect, it } from "vitest";
import { mount, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const call = (output: unknown, name = "reader_formats") => ({
  id: "r1",
  name,
  input: "{}",
  output: JSON.stringify(output),
  ok: true,
});
const open = { tools: { collapsedOther: false } };

describe("a package's JSON result", () => {
  it("draws a reader result as a card: type, path, size, summary, truncation and metadata", async () => {
    const m = await mount(
      [
        call({
          kind: "pdf",
          path: "docs/spec.pdf",
          size: 2048,
          count: 12,
          summary: "PDF, 12 pages",
          text: "",
          truncated: true,
          meta: [{ key: "Title", value: "Spec" }],
          columns: [],
          rows: [],
          entries: [],
        }),
      ],
      open,
    );
    const frame = m.view.frame();
    for (const text of ["pdf", "docs/spec.pdf", "2.0 KiB", "PDF, 12 pages", "truncated", "Title"]) {
      expect(frame).toContain(text);
    }
    expect(frame).not.toContain('"summary"');
  });

  it("draws columns and rows as a table whose columns line up", async () => {
    const m = await mount(
      [
        call({
          kind: "sqlite",
          path: "a.db",
          columns: ["id", "name"],
          rows: [
            ["1", "alpha"],
            ["22", "b"],
          ],
        }),
      ],
      open,
    );
    const rows = m.view.frame().split("\n");
    const at = (text: string) => rows.find((row) => row.includes(text))?.indexOf(text) ?? -1;
    expect(at("name")).toBeGreaterThan(0);
    expect(at("alpha")).toBe(at("name"));
    const small = rows.find((row) => row.includes("22"))?.indexOf("b");
    expect(small).toBe(at("name"));
  });

  it("draws archive entries as an indented tree and folds the rest behind a button", async () => {
    const entries = [
      { path: "src/", size: 0, dir: true },
      { path: "src/a.ts", size: 10, dir: false },
      { path: "src/b.ts", size: 20, dir: false },
    ];
    const m = await mount([call({ kind: "zip", path: "a.zip", entries })], {
      ...open,
      pluginViews: { resultRows: 2 },
    });
    const frame = m.view.frame();
    expect(frame).toContain("a.ts");
    expect(frame).not.toContain("b.ts");
    await toggle(m, /Show 1 more/u);
    expect(m.view.frame()).toContain("b.ts");
  });

  it("reads a JSON file's text as folding keys instead of a block of braces", async () => {
    const text = JSON.stringify({ users: [{ name: "ada" }], meta: { total: 3 } });
    const m = await mount([call({ kind: "json", path: "d.json", summary: "object", text })], open);
    const frame = m.view.frame();
    expect(frame).toContain("users");
    expect(frame).toContain("meta");
    expect(frame).not.toContain('"users"');
  });

  it("draws a command's unified diff with the diff view, not as plain lines", async () => {
    const text =
      "diff --git a/n.txt b/n.txt\n--- a/n.txt\n+++ b/n.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three";
    const m = await mount([call({ text, truncated: false }, "git_diff")], open);
    const frame = m.view.frame();
    expect(frame).toContain("three");
    expect(frame).not.toContain("diff --git");
  });

  it("shows the folders above files an archive lists without folder entries", async () => {
    const entries = [
      { path: "src/app.ts", size: 10, dir: false },
      { path: "src/lib/util.ts", size: 20, dir: false },
    ];
    const m = await mount([call({ kind: "zip", path: "a.zip", entries })], open);
    const frame = m.view.frame();
    expect(frame).toContain("src/");
    expect(frame).toContain("lib/");
    expect(frame.indexOf("src/")).toBeLessThan(frame.indexOf("app.ts"));
  });

  it("shows other JSON as folding key and value rows instead of a raw block", async () => {
    const m = await mount([call({ status: "ok", nested: { inner: { deep: 1 } } }, "ping")], open);
    const frame = m.view.frame();
    expect(frame).toContain("status");
    expect(frame).toContain("ok");
    expect(frame).toContain("nested");
    expect(frame).not.toContain('"status"');
    expect(frame).not.toContain("deep");
    expect(frame).toContain("inner");
    await toggle(m, /inner/u);
    expect(m.view.frame()).toContain("deep");
  });

  it("draws a command-style { text, truncated } result as its text, with a chip only when cut", async () => {
    const m = await mount(
      [call({ text: "## main\n M a.txt", truncated: false }, "git_status")],
      open,
    );
    const frame = m.view.frame();
    expect(frame).toContain("## main");
    expect(frame).toContain("M a.txt");
    expect(frame).not.toContain("truncated");
    expect(frame).not.toContain("false");
  });
});
