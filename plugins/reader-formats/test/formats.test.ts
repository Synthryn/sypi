import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { c } from "tar";
import { openPdf } from "../src/pdf.ts";
import { maxPagesOf } from "../src/settings.ts";
import { queryJson, parseJson } from "../src/json.ts";
import { checkSql, querySqlite, runQuery } from "../src/sqlite.ts";
import { fit, parsePages, runTool, type Context, type Output } from "../src/tools.ts";
import { makeZip, objectStreamPdf, samplePdf } from "./fixtures.ts";

let root: string;
let outside: string;
let ctx: Context;
const refused = (out: Output) => ({ kind: out.kind, summary: out.summary, count: out.count });
const run = (tool: string, input: Record<string, unknown>): Promise<Output> =>
  runTool(ctx, tool, input);

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-reader-")));
  outside = join(root, "outside.json");
  const workspace = join(root, "ws");
  mkdirSync(join(workspace, "pack/inner"), { recursive: true });
  ctx = { workspace, queryEntry: "" };
  writeFileSync(outside, '{"secret":true}');
  symlinkSync(outside, join(workspace, "link.json"));
  writeFileSync(join(workspace, "a.pdf"), samplePdf());
  writeFileSync(join(workspace, "os.pdf"), objectStreamPdf());
  writeFileSync(
    join(workspace, "a.zip"),
    makeZip([
      { name: "docs/", data: Buffer.alloc(0) },
      { name: "docs/readme.txt", data: Buffer.from("hello from zip\n".repeat(50)), deflate: true },
      { name: "bin.dat", data: Buffer.from([1, 2, 0, 3]) },
    ]),
  );
  writeFileSync(join(workspace, "pack/inner/note.txt"), "tar note ünï\n");
  writeFileSync(join(workspace, "pack/top.txt"), "x".repeat(40000));
  await c({ cwd: workspace, file: join(workspace, "a.tar"), portable: true }, ["pack"]);
  await c({ cwd: workspace, file: join(workspace, "a.tgz"), gzip: true, portable: true }, ["pack"]);
  writeFileSync(
    join(workspace, "data.json"),
    JSON.stringify({
      users: [
        { name: "ann", tags: ["a", "b"] },
        { name: "bob", tags: [] },
      ],
      "odd key": 1,
    }),
  );
  writeFileSync(join(workspace, "lines.jsonl"), '{"a":1}\n{"a":2}\n');
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(workspace, "app.db"));
  db.exec(
    "CREATE TABLE people(id INTEGER PRIMARY KEY, name TEXT, blob BLOB); CREATE VIEW names AS SELECT name FROM people;",
  );
  const insert = db.prepare("INSERT INTO people(name, blob) VALUES (?, ?)");
  for (let i = 0; i < 300; i++) insert.run(`person ${i}`, i === 0 ? Buffer.from([1, 2, 3]) : null);
  db.close();
  writeFileSync(join(workspace, "notes.txt"), gzipSync("not an archive").toString("latin1"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("pdf.read", () => {
  it("extracts lines, escapes, kerning gaps and ToUnicode text per page, with metadata", async () => {
    const out = await run("pdf.read", { path: "a.pdf" });
    expect(out.count).toBe(2);
    expect(out.text).toBe(
      "--- page 1 ---\nHello (PDF) world\nSecond line\n\n--- page 2 ---\nCabbc",
    );
    expect(out.meta).toContainEqual({ key: "Title", value: "Quarterly (draft)" });
    expect(out.meta).toContainEqual({ key: "Author", value: "Ada" });
  });

  it("reads only the requested pages and rejects nonsense ranges", async () => {
    expect((await run("pdf.read", { path: "a.pdf", pages: "2" })).text).toBe(
      "--- page 2 ---\nCabbc",
    );
    await expect(run("pdf.read", { path: "a.pdf", pages: "9" })).rejects.toThrow(
      "none of the requested pages",
    );
    await expect(run("pdf.read", { path: "a.pdf", pages: "x" })).rejects.toThrow(
      "Invalid page range",
    );
    expect(parsePages("2-", 4)).toEqual([2, 3, 4]);
  });

  it("finds pages inside object streams", () => {
    expect(openPdf(objectStreamPdf()).text(0)).toBe("From object stream");
  });

  it("refuses files that are not PDFs or are encrypted", async () => {
    expect(() => openPdf(Buffer.from("hello"))).toThrow("Not a PDF");
    expect(() => openPdf(Buffer.from("%PDF-1.4\ntrailer << /Encrypt 5 0 R >>"))).toThrow(
      "Encrypted",
    );
  });
});

describe("archives", () => {
  it.each(["a.zip", "a.tar", "a.tgz"])("lists %s with sizes and directories", async (path) => {
    const out = await run("archive.list", { path });
    const files = out.entries.filter((e) => !e.dir).map((e) => e.path);
    expect(files.some((f) => f.endsWith("readme.txt") || f.endsWith("note.txt"))).toBe(true);
    expect(out.entries.some((e) => e.dir)).toBe(true);
    expect(out.kind).toBe(path === "a.zip" ? "zip" : path === "a.tar" ? "tar" : "tar.gz");
  });

  it("caps a long listing at 128 entries but reports the full count", async () => {
    writeFileSync(
      join(ctx.workspace, "many.zip"),
      makeZip(
        Array.from({ length: 200 }, (_, i) => ({ name: `f${i}.txt`, data: Buffer.from("x") })),
      ),
    );
    const out = await run("archive.list", { path: "many.zip" });
    expect(out).toMatchObject({ count: 200, truncated: true });
    expect(out.entries).toHaveLength(128);
  });

  it("filters by prefix", async () => {
    expect(
      (await run("archive.list", { path: "a.tar", prefix: "pack/inner" })).entries.map(
        (e) => e.path,
      ),
    ).toEqual(["pack/inner/", "pack/inner/note.txt"]);
  });

  it("reads a deflated zip entry and caps it with a truncated flag", async () => {
    const full = await run("archive.read", { path: "a.zip", entry: "docs/readme.txt" });
    expect(full.text).toBe("hello from zip\n".repeat(50));
    const part = await run("archive.read", {
      path: "a.zip",
      entry: "docs/readme.txt",
      maxBytes: 10,
    });
    expect(part).toMatchObject({ text: "hello from", truncated: true, count: 750 });
  });

  it.each(["a.tar", "a.tgz"])(
    "reads tar entries from %s, including UTF-8 and large bodies",
    async (path) => {
      expect((await run("archive.read", { path, entry: "pack/inner/note.txt" })).text).toBe(
        "tar note ünï\n",
      );
      const big = await run("archive.read", { path, entry: "pack/top.txt", maxBytes: 100 });
      expect(big).toMatchObject({ truncated: true, count: 40000 });
      expect(big.text).toBe("x".repeat(100));
    },
  );

  it("refuses binary, missing, directory and non-archive inputs clearly", async () => {
    await expect(run("archive.read", { path: "a.zip", entry: "bin.dat" })).rejects.toThrow(
      "binary",
    );
    await expect(run("archive.read", { path: "a.zip", entry: "nope" })).rejects.toThrow(
      "No entry nope",
    );
    await expect(run("archive.read", { path: "a.tar", entry: "pack/" })).rejects.toThrow(
      "directory",
    );
  });

  it("answers a file of the wrong format with a typed refusal, not a thrown error", async () => {
    expect(refused(await run("archive.list", { path: "data.json" }))).toEqual({
      kind: "unsupported",
      summary: expect.stringContaining("Unsupported archive"),
      count: 0,
    });
    expect(refused(await run("archive.list", { path: "notes.txt" })).kind).toBe("unsupported");
    expect(refused(await run("pdf.read", { path: "notes.txt" })).summary).toContain("Not a PDF");
    expect(refused(await run("json.query", { path: "notes.txt" })).summary).toContain(
      "Invalid JSON",
    );
    // A bad request is still an error: only the file is refused.
    await expect(run("pdf.read", { path: "missing.pdf" })).rejects.toThrow("No such file");
  });
});

describe("sqlite", () => {
  it("allows only one SELECT or PRAGMA table_info", () => {
    expect(checkSql(" select 1; ")).toBe("select 1");
    for (const bad of [
      "DELETE FROM people",
      "select 1; select 2",
      "PRAGMA journal_mode=off",
      "attach 'x' as y",
      "",
    ])
      expect(() => checkSql(bad)).toThrow(/SQL statement|Only SELECT/u);
  });

  it("returns columns, stringified cells and caps rows", async () => {
    const file = join(ctx.workspace, "app.db");
    const result = await runQuery({
      file,
      sql: "SELECT id, name, blob FROM people ORDER BY id",
      limit: 3,
    });
    expect(result).toEqual({
      columns: ["id", "name", "blob"],
      rows: [
        ["1", "person 0", "<blob 3 bytes>"],
        ["2", "person 1", "NULL"],
        ["3", "person 2", "NULL"],
      ],
      more: true,
    });
    expect(
      (await runQuery({ file, sql: "PRAGMA table_info(people)", limit: 10 })).rows.map((r) => r[1]),
    ).toEqual(["id", "name", "blob"]);
  });

  it("cannot write even through a SELECT-led statement", async () => {
    await expect(
      runQuery({
        file: join(ctx.workspace, "app.db"),
        sql: "WITH x AS (SELECT 1) DELETE FROM people",
        limit: 5,
      }),
    ).rejects.toThrow("readonly database");
  });
});

describe("sqlite deadline", () => {
  it("stops a runaway query in its child process and stays usable afterwards", async () => {
    const entry = resolve(import.meta.dirname, "../dist/main.js");
    const file = join(ctx.workspace, "app.db");
    const sql =
      "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n";
    await expect(querySqlite({ file, sql, limit: 5 }, entry, 400)).rejects.toThrow(
      "exceeded 400 ms",
    );
    expect(
      (await querySqlite({ file, sql: "SELECT 1 AS one", limit: 5 }, entry, 5000)).rows,
    ).toEqual([["1"]]);
  });
});

describe("sqlite cancellation", () => {
  it("kills the query child when the call is aborted", async () => {
    const entry = resolve(import.meta.dirname, "../dist/main.js");
    const file = join(ctx.workspace, "app.db");
    const sql =
      "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n";
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 300);
    const started = Date.now();
    await expect(querySqlite({ file, sql, limit: 5 }, entry, 20000, abort.signal)).rejects.toThrow(
      "cancelled",
    );
    expect(Date.now() - started).toBeLessThan(5000);
    // A signal that is already aborted never starts the child; a live one changes nothing.
    await expect(
      querySqlite({ file, sql: "SELECT 1", limit: 1 }, entry, 5000, AbortSignal.abort()),
    ).rejects.toThrow(/abort/iu);
    const live = new AbortController();
    expect(
      (await querySqlite({ file, sql: "SELECT 1 AS one", limit: 5 }, entry, 5000, live.signal))
        .rows,
    ).toEqual([["1"]]);
  });
});

describe("json.query", () => {
  it("walks paths, fan-out, slices and functions", async () => {
    expect(
      JSON.parse((await run("json.query", { path: "data.json", query: ".users[0].name" })).text),
    ).toBe("ann");
    expect(
      JSON.parse((await run("json.query", { path: "data.json", query: ".users[*].name" })).text),
    ).toEqual(["ann", "bob"]);
    expect(
      JSON.parse((await run("json.query", { path: "data.json", query: '["odd key"]' })).text),
    ).toBe(1);
    expect(
      JSON.parse((await run("json.query", { path: "data.json", query: ".users | length" })).text),
    ).toBe(2);
    expect(
      JSON.parse((await run("json.query", { path: "data.json", query: ".users[-1].name" })).text),
    ).toBe("bob");
    expect(
      JSON.parse((await run("json.query", { path: "data.json", query: ". | keys" })).text),
    ).toEqual(["users", "odd key"]);
    expect(
      JSON.parse((await run("json.query", { path: "lines.jsonl", query: "[*].a" })).text),
    ).toEqual([1, 2]);
  });

  it("pages long output with offset and reports a missing path", async () => {
    const data = { big: "y".repeat(40000) };
    const first = queryJson(data, ".big", 0, 16000);
    expect(first.total).toBe(40002);
    expect(queryJson(data, ".big", 16000, 16000).text).toHaveLength(16000);
    expect(() => queryJson(data, ".nope", 0, 10)).toThrow("matched nothing");
    expect(() => parseJson("{bad")).toThrow("Invalid JSON");
  });
});

describe("workspace confinement and caps", () => {
  it("refuses symlinks that leave the workspace, parent paths and absolute paths", async () => {
    await expect(run("json.query", { path: "link.json" })).rejects.toThrow("inside the workspace");
    await expect(run("json.query", { path: "../outside.json" })).rejects.toThrow(
      "inside the workspace",
    );
    await expect(run("json.query", { path: outside })).rejects.toThrow("inside the workspace");
    await expect(run("json.query", { path: "missing.json" })).rejects.toThrow("No such file");
    await expect(run("json.query", { path: "pack" })).rejects.toThrow("Not a regular file");
  });

  it("rejects malformed inputs and unknown tools", async () => {
    await expect(run("sqlite.query", { path: "app.db", limit: 5000 })).rejects.toThrow("limit");
    await expect(run("constructor", {})).rejects.toThrow("Unknown tool");
    await expect(runTool(ctx, "json.query", "x")).rejects.toThrow("Invalid input");
  });

  it("fits oversized tables into the frame budget and marks them truncated", () => {
    const out: Output = {
      kind: "sqlite",
      path: "x",
      size: 1,
      count: 0,
      summary: "",
      text: "",
      truncated: false,
      meta: [],
      columns: ["c"],
      rows: Array.from({ length: 128 }, () => ["z".repeat(500)]),
      entries: [],
    };
    const fitted = fit(out);
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(40000);
    expect(fitted.truncated).toBe(true);
  });
});

const rels = (...targets: string[]) =>
  `<Relationships>${targets.map((t, i) => `<Relationship Id="rId${i + 1}" Target="${t}"/>`).join("")}</Relationships>`;

describe("document.read", () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const docx = `<?xml version="1.0"?><w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan &amp; scope</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:t>world</w:t></w:r><w:r><w:tab/><w:t>x</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>item</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<mc:AlternateContent xmlns:mc="m"><mc:Choice><w:p><w:r><w:t>boxed</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>boxed</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>
<w:p><w:r><w:br w:type="page"/><w:t>Second page</w:t></w:r></w:p></w:body></w:document>`;
  const A = 'xmlns:a="a" xmlns:p="p" xmlns:r="r"';
  const slide = (...lines: string[]) =>
    `<p:sld ${A}>${lines.map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join("")}</p:sld>`;
  const xlsxSheet = `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>42</v></c></row>
<row r="2"><c r="B2" t="inlineStr"><is><t>inline</t></is></c><c r="D2" t="b"><v>1</v></c></row>
<row r="3"/></sheetData></worksheet>`;
  beforeAll(() => {
    const ws = ctx.workspace;
    writeFileSync(
      join(ws, "a.docx"),
      makeZip([{ name: "word/document.xml", data: Buffer.from(docx), deflate: true }]),
    );
    writeFileSync(
      join(ws, "a.pptx"),
      makeZip([
        // Deck order is slide2 then slide1: the presentation, not the file name, orders slides.
        {
          name: "ppt/presentation.xml",
          data: Buffer.from(
            `<p:presentation ${A}><p:sldIdLst><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/></p:sldIdLst></p:presentation>`,
          ),
        },
        {
          name: "ppt/_rels/presentation.xml.rels",
          data: Buffer.from(rels("slides/slide2.xml", "slides/slide1.xml")),
        },
        { name: "ppt/slides/slide1.xml", data: Buffer.from(slide("Last", "one")), deflate: true },
        {
          name: "ppt/slides/slide2.xml",
          data: Buffer.from(slide("Title &lt;1&gt;")),
          deflate: true,
        },
      ]),
    );
    writeFileSync(
      join(ws, "a.xlsx"),
      makeZip([
        {
          name: "xl/workbook.xml",
          data: Buffer.from(
            '<workbook xmlns:r="r"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>',
          ),
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          data: Buffer.from(rels("worksheets/sheet1.xml", "worksheets/sheet2.xml")),
        },
        {
          name: "xl/sharedStrings.xml",
          data: Buffer.from(
            "<sst><si><t>Name</t></si><si><r><t>x</t></r><rPh><t>ignored</t></rPh></si></sst>",
          ),
        },
        { name: "xl/worksheets/sheet1.xml", data: Buffer.from(xlsxSheet), deflate: true },
        {
          name: "xl/worksheets/sheet2.xml",
          data: Buffer.from("<worksheet><sheetData/></worksheet>"),
        },
      ]),
    );
  });

  it("reads Word text with headings, lists, tables and page breaks, without deleted or duplicated text", async () => {
    const out = await run("document.read", { path: "a.docx" });
    expect(out.kind).toBe("docx");
    expect(out.count).toBe(2);
    expect(out.text).toBe(
      "--- page 1 ---\n# Plan & scope\nHello world\tx\n- item\nA1 | B1\nboxed\n\n--- page 2 ---\nSecond page",
    );
    expect((await run("document.read", { path: "a.docx", pages: "2" })).text).toBe(
      "--- page 2 ---\nSecond page",
    );
  });

  it("reads slides in deck order and sheets as aligned tab-separated rows", async () => {
    expect((await run("document.read", { path: "a.pptx" })).text).toBe(
      "--- slide 1 ---\nTitle <1>\n\n--- slide 2 ---\nLast\none",
    );
    const sheet = await run("document.read", { path: "a.xlsx" });
    expect(sheet.kind).toBe("xlsx");
    expect(sheet.text).toBe(
      '--- sheet "Data" ---\nName\t\t42\n\tinline\t\tTRUE\n\n--- sheet "Empty" ---\n(no text)',
    );
  });

  it("caps one read at the maxPages setting and says more remains; the default control reads all", async () => {
    const capped = await runTool({ ...ctx, maxPages: 1 }, "document.read", {
      path: "a.pptx",
      pages: "1-2",
    });
    expect(capped.text).toBe("--- slide 1 ---\nTitle <1>");
    expect(capped.truncated).toBe(true);
    const all = await run("document.read", { path: "a.pptx", pages: "1-2" });
    expect(all.truncated).toBe(false);
    const pdf = await runTool({ ...ctx, maxPages: 1 }, "pdf.read", { path: "a.pdf", pages: "1-2" });
    expect(pdf.text).toBe("--- page 1 ---\nHello (PDF) world\nSecond line");
    expect(maxPagesOf('{"maxPages":7,"workspace":"w"}')).toBe(7);
    for (const bad of [undefined, "{", '{"maxPages":0}', '{"maxPages":"7"}', '{"maxPages":201}'])
      expect(maxPagesOf(bad)).toBe(50);
  });

  it("answers a plain zip or non-archive as unsupported rather than failing", async () => {
    expect(refused(await run("document.read", { path: "a.zip" })).kind).toBe("unsupported");
    expect(refused(await run("document.read", { path: "notes.txt" })).kind).toBe("unsupported");
  });
});
