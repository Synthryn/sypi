import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { c } from "tar";
import { ADDRESS_USAGE, readAddress } from "../src/address.ts";
import type { Context } from "../src/tools.ts";
import { makeZip, makeZip64 } from "./fixtures.ts";

let root: string;
let ctx: Context;
const read = async (path: string, query = ""): Promise<string> =>
  (await readAddress(ctx, { path, query })).text;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-reader-address-")));
  const workspace = join(root, "ws");
  mkdirSync(join(workspace, "pack/inner"), { recursive: true });
  // The SQLite query child re-enters the built bundle, as in the deadline test.
  ctx = { workspace, queryEntry: resolve(import.meta.dirname, "../dist/main.js") };
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(workspace, "shop.db"));
  db.exec(
    "CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT, price INTEGER); CREATE VIEW cheap AS SELECT name FROM items WHERE price < 4;",
  );
  const insert = db.prepare("INSERT INTO items(name, price) VALUES (?, ?)");
  for (const [name, price] of [
    ["apple", 3],
    ["pear", 5],
    ["fig", 9],
    ["plum", 5],
    ["kiwi", 2],
  ] as const)
    insert.run(name, price);
  db.close();
  copyFileSync(join(workspace, "shop.db"), join(root, "outside.db"));
  copyFileSync(join(workspace, "shop.db"), join(workspace, "noext"));
  const entries = [
    { name: "docs/", data: Buffer.alloc(0) },
    { name: "docs/readme.md", data: Buffer.from("hello\nworld\n"), deflate: true },
    { name: "top.txt", data: Buffer.from("top\n") },
    { name: "bin.dat", data: Buffer.from([1, 2, 0, 3]) },
  ];
  writeFileSync(join(workspace, "a.zip"), makeZip(entries));
  // Zip-based formats are found by content, whatever the name says.
  for (const name of ["lib.jar", "report.docx", "sheet.xlsx", "book.epub", "plain"])
    writeFileSync(join(workspace, name), makeZip(entries));
  writeFileSync(join(workspace, "wide.zip"), makeZip64(entries));
  writeFileSync(join(workspace, "pack/inner/note.txt"), "tar note\n");
  const deep = join(workspace, "d".repeat(60), "e".repeat(60), "f".repeat(60));
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, "long.txt"), "long name body\n");
  await c({ cwd: workspace, file: join(workspace, "a.tar"), portable: true }, [
    "pack",
    "d".repeat(60),
  ]);
  writeFileSync(join(workspace, "a.tgz"), gzipSync(readFileSync(join(workspace, "a.tar"))));
  writeFileSync(join(workspace, "data.json"), "{}");
  writeFileSync(join(root, "outside.zip"), makeZip(entries));
  symlinkSync(join(root, "outside.db"), join(workspace, "escape.db"));
  symlinkSync(join(workspace, "a.zip"), join(workspace, "inside.zip"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("@reader-formats SQLite", () => {
  it("lists tables and views with their columns", async () => {
    const text = await read("shop.db");
    expect(text).toContain("items  table  id INTEGER, name TEXT, price INTEGER");
    expect(text).toContain("cheap  view");
  });

  it("pages, filters and orders one table", async () => {
    expect(await read("shop.db/items", "limit=2&offset=1&order=id")).toBe(
      "id | name | price\n2 | pear | 5\n3 | fig | 9\n[more rows; continue with ?offset=3]",
    );
    expect(await read("shop.db/items", "where=price>=5&order=price DESC, id")).toBe(
      "id | name | price\n3 | fig | 9\n2 | pear | 5\n4 | plum | 5",
    );
    expect(await read("shop.db/items", "where=price>100")).toBe("(no rows)");
  });

  it("runs one read-only SELECT, paged", async () => {
    expect(await read("shop.db", "q=SELECT count(*) AS n FROM items")).toBe("n\n5");
    expect(await read("shop.db", "q=SELECT id FROM items ORDER BY id&limit=2&offset=3")).toBe(
      "id\n4\n5",
    );
  });

  it("refuses anything that writes or is not one statement, and keeps the data", async () => {
    for (const [sql, reason] of [
      ["DELETE FROM items", "Only SELECT"],
      ["DROP TABLE items", "Only SELECT"],
      ["WITH t AS (SELECT 1) DELETE FROM items", "readonly"],
      ["SELECT 1; DELETE FROM items", "exactly one"],
    ] as const)
      await expect(read("shop.db", `q=${sql}`)).rejects.toThrow(reason);
    expect(await read("shop.db", "q=SELECT count(*) AS n FROM items")).toBe("n\n5");
  });

  it("refuses bad selectors and a missing table with the reason", async () => {
    await expect(read("shop.db/items", "limit=0")).rejects.toThrow("limit must be");
    await expect(read("shop.db/items", "bogus=1")).rejects.toThrow("unknown ?bogus=");
    await expect(read("shop.db/items", "q=SELECT 1")).rejects.toThrow("drop the table");
    await expect(read("shop.db", "q=SELECT 1&where=x")).rejects.toThrow("whole statement");
    await expect(read("shop.db/items", "where=1;2")).rejects.toThrow("no ;");
    await expect(read("shop.db/nope")).rejects.toThrow('no table or view "nope"');
  });

  it("finds a database by content, not by name", async () => {
    expect(await read("noext/items", "limit=1")).toContain("1 | apple | 3");
  });
});

describe("@reader-formats archives", () => {
  it("lists a zip with sizes and folders, and lists under a folder", async () => {
    expect(await read("a.zip")).toBe(
      [
        "       dir  docs/",
        "      12 B  docs/readme.md",
        "       4 B  top.txt",
        "       4 B  bin.dat",
      ].join("\n"),
    );
    const folder = "       dir  docs/\n      12 B  docs/readme.md";
    expect(await read("a.zip/docs/")).toBe(folder);
    expect(await read("a.zip/docs")).toBe(folder);
  });

  it("reads one text entry, and refuses binary, missing and query selectors", async () => {
    expect(await read("a.zip/docs/readme.md")).toBe("hello\nworld\n");
    expect(await read("a.zip/top.txt")).toBe("top\n");
    await expect(read("a.zip/bin.dat")).rejects.toThrow("binary");
    await expect(read("a.zip/absent.txt")).rejects.toThrow("No entry absent.txt");
    await expect(read("a.zip/top.txt", "q=x")).rejects.toThrow("no ?query");
  });

  it("reads zip64 archives, with wide sizes and offsets in extra fields", async () => {
    expect(await read("wide.zip")).toBe(await read("a.zip"));
    expect(await read("wide.zip/docs/readme.md")).toBe("hello\nworld\n");
    expect(await read("wide.zip/top.txt")).toBe("top\n");
  });

  it("finds zip-based formats by content", async () => {
    for (const name of ["lib.jar", "report.docx", "sheet.xlsx", "book.epub", "plain"])
      expect(await read(`${name}/top.txt`), name).toBe("top\n");
  });

  it("reads tar and tar.gz entries, including pax long names", async () => {
    for (const archive of ["a.tar", "a.tgz"]) {
      expect(await read(`${archive}/pack/inner/note.txt`)).toBe("tar note\n");
      expect(await read(archive)).toContain("pack/inner/note.txt");
      expect(await read(`${archive}/pack/inner/`)).toContain("pack/inner/note.txt");
      const long = ["d", "e", "f"].map((letter) => letter.repeat(60)).join("/");
      expect(await read(`${archive}/${long}/long.txt`)).toBe("long name body\n");
    }
  });

  it("says what a file is when it is neither a database nor an archive", async () => {
    await expect(read("data.json")).rejects.toThrow(
      "data.json is not a SQLite database, zip, tar or tar.gz",
    );
    expect(await read("")).toBe(ADDRESS_USAGE);
  });
});

describe("@reader-formats stays inside the workspace", () => {
  it("reads a file the workspace holds, also through a link that stays inside", async () => {
    expect(await read("inside.zip/top.txt")).toBe("top\n");
    expect(await read("shop.db", "q=SELECT 1 AS one")).toBe("one\n1");
  });

  it("refuses a link or a path that leaves it, for both a database and an archive", async () => {
    for (const path of [
      "escape.db",
      "../outside.db",
      "../outside.zip/top.txt",
      "pack/../../outside.db",
    ])
      await expect(read(path), path).rejects.toThrow("inside the workspace");
    await expect(read("/etc/hosts")).rejects.toThrow("No file in the workspace");
  });
});
