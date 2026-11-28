import { afterEach, describe, expect, it } from "vitest";
import { Refusal } from "../src/consumer.ts";
import { app, cleanup, workspace } from "./helpers.ts";

afterEach(cleanup);

const REPO = {
  "src/a.ts": 'import "./b";\nimport "./c";\n',
  "src/b.ts": 'import "./d";\n',
  "src/c.ts": 'import "./d";\n',
  "src/d.ts": 'import "./a";\n',
  "src/e.ts": "export {};\n",
};

describe("deps.query", () => {
  it("answers what a file imports, what imports it, or both", async () => {
    const box = workspace(REPO);
    const { query } = app(box.dir, box.data);
    const out = (await query({ file: "src/b.ts", direction: "out", depth: 1 })).text;
    expect(out).toContain("Imports (1)");
    expect(out).toContain("src/d.ts");
    expect(out).not.toContain("Imported by");
    const into = (await query({ file: "b.ts", direction: "in", depth: 2 })).text;
    expect(into).toContain("src/a.ts");
    expect(into).toContain("src/d.ts");
    expect(into).not.toContain("Imports (");
    const both = await query({ file: "src/d.ts" });
    expect(both.text).toContain("in an import cycle");
    expect(both.files).toBe(5);
    expect(both.imports).toBe(5);
  });

  it("gives an overview without a file: cycles, busiest files, files nothing imports", async () => {
    const box = workspace(REPO);
    const { text } = await app(box.dir, box.data).query({});
    expect(text).toContain("5 files, 5 imports");
    expect(text).toContain("src/a.ts -> src/b.ts -> src/d.ts -> src/a.ts");
    expect(text).toMatch(/2 importers\s+src\/d\.ts/u);
    expect(text).toContain("Files nothing imports (1):\n  src/e.ts");
  });

  it("refuses a file outside the graph with a suggestion, and a depth past the setting", async () => {
    const box = workspace(REPO);
    const { query } = app(box.dir, box.data, { maxDepth: 3 });
    await expect(query({ file: "src/zzz.ts" })).rejects.toThrow(Refusal);
    await expect(query({ file: "src/zzz.ts" })).rejects.toThrow(/not in the import graph/u);
    await expect(query({ file: "src/.ts" })).rejects.toThrow(/not in the import graph/u);
    await expect(query({ file: "src/a.ts", depth: 4 })).rejects.toThrow(/1 to 3/u);
    await expect(query({ file: "src/a.ts", direction: "up" })).rejects.toThrow(/direction/u);
    await expect(query({ file: "src/a.ts", extra: 1 })).rejects.toThrow(/Invalid input/u);
    await expect(query({ file: "e.t" })).rejects.toThrow(/Did you mean: src\/e\.ts/u);
  });

  it("follows the settings: depth, languages and the exclude globs change the answer", async () => {
    const box = workspace(REPO);
    const chain = {
      "x/1.ts": 'import "./2";\n',
      "x/2.ts": 'import "./3";\n',
      "x/3.ts": 'import "./4";\n',
      "x/4.ts": "",
    };
    box.put(chain);
    const test = app(box.dir, box.data, { depth: 1 });
    const shallow = (await test.query({ file: "x/1.ts", direction: "out" })).text;
    test.set({ depth: 3 });
    const deep = (await test.query({ file: "x/1.ts", direction: "out" })).text;
    expect(shallow).toContain("x/2.ts");
    expect(shallow).not.toContain("x/3.ts");
    expect(deep).toContain("x/4.ts");
    test.set({ exclude: ["x/3.ts"] });
    expect((await test.query({ file: "x/1.ts", direction: "out", depth: 3 })).text).not.toContain(
      "x/4.ts",
    );
    test.set({ languages: ["py"] });
    await expect(test.query({ file: "x/1.ts" })).rejects.toThrow(/not in the import graph/u);
    test.set({ enabled: false });
    await expect(test.query({})).rejects.toThrow(/turned off/u);
  });

  it("caps a list at the setting and says how many are left", async () => {
    const files: Record<string, string> = { "hub.ts": "export {};\n" };
    for (let at = 0; at < 8; at += 1) files[`u${at}.ts`] = 'import "./hub";\n';
    const box = workspace(files);
    const { text } = await app(box.dir, box.data, { listFiles: 5 }).query({
      file: "hub.ts",
      direction: "in",
    });
    expect(text).toContain("(8)");
    expect(text).toContain("+3 more");
  });

  it("keeps an answer inside one host frame", async () => {
    const files: Record<string, string> = { "hub.ts": "export {};\n" };
    for (let at = 0; at < 400; at += 1)
      files[`${"d".repeat(120)}/${"f".repeat(100)}${at}.ts`] = 'import "../hub";\n';
    const box = workspace(files);
    const result = await app(box.dir, box.data, { listFiles: 400 }).query({
      file: "hub.ts",
      direction: "in",
    });
    expect(Buffer.byteLength(JSON.stringify(result.text))).toBeLessThan(52_000);
    expect(result.truncated).toBe(true);
  });
});
