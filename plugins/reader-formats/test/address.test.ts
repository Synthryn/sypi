import {
  copyFileSync,
  fstatSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { create } from "tar";
import { ADDRESS_USAGE, readAddress } from "../src/address.ts";
import { readMember } from "../src/archive.ts";
import { runTool, type Context } from "../src/tools.ts";
import { makeZip, makeZip64 } from "./fixtures.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

// The host takes no plugin string over 16384 bytes, and a frame is at most 65536 bytes.
const frame = (text: string) => {
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16384);
  return Buffer.byteLength(JSON.stringify({ text }));
};

const sample = () => makeZip64([{ name: "top.txt", data: Buffer.from("top\n") }]);
/** Where the records sit in a one-entry `makeZip64` file. */
const layout = (zip: Buffer) => {
  const wideEnd = zip.length - 22 - 20 - 56;
  const directory = Number(zip.readBigUInt64LE(wideEnd + 48));
  return { wideEnd, locator: zip.length - 22 - 20, directory, extra: directory + 46 + 7 };
};

/** Descriptors this process holds on any of `paths`. */
const heldOpen = (paths: string[]): number => {
  const inodes = new Set(paths.map((path) => statSync(path).ino));
  return readdirSync("/dev/fd").filter((fd) => {
    try {
      return inodes.has(fstatSync(Number(fd)).ino);
    } catch {
      return false; // the listing's own descriptor is already closed
    }
  }).length;
};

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
  await create({ cwd: workspace, file: join(workspace, "a.tar"), portable: true }, [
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
    await expect(read("a.zip/top.txt", "q=x")).rejects.toThrow("archives take offset");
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

describe("@reader-formats replies fit one host frame and page", () => {
  it("pages a large entry by byte offset so the pieces rebuild it exactly, even across characters", async () => {
    // 2-byte characters and escapes: raw size, character count and escaped size all differ.
    const original = `${'é"\n'.repeat(60000)}end`;
    writeFileSync(
      join(ctx.workspace, "big.zip"),
      makeZip([{ name: "big.txt", data: Buffer.from(original), deflate: true }]),
    );
    let rebuilt = "";
    let offset = 0;
    let pieces = 0;
    for (;;) {
      const text = await read("big.zip/big.txt", `offset=${offset}`);
      expect(frame(text)).toBeLessThanOrEqual(65536 - 4096);
      pieces++;
      const cut = /\n\[entry cut at byte (\d+) of (\d+); continue with \?offset=(\d+)\]$/u.exec(
        text,
      );
      if (!cut) {
        rebuilt += text;
        break;
      }
      expect(cut[3]).toBe(cut[1]);
      rebuilt += text.slice(0, cut.index);
      offset = Number(cut[1]);
    }
    expect(pieces).toBeGreaterThan(2);
    expect(rebuilt).toBe(original);
  });

  it("reads a tar entry from an offset, and starts after a partly skipped character", async () => {
    expect(await read("a.zip/docs/readme.md", "offset=6")).toBe("world\n");
    for (const archive of ["a.tar", "a.tgz"])
      expect(await read(`${archive}/pack/inner/note.txt`, "offset=4")).toBe("note\n");
    writeFileSync(
      join(ctx.workspace, "utf.zip"),
      makeZip([{ name: "u.txt", data: Buffer.from("aéb") }]),
    );
    expect(await read("utf.zip/u.txt", "offset=2")).toBe("b");
    expect(await read("utf.zip/u.txt", "offset=99")).toContain("none at offset 99");
    await expect(read("utf.zip/u.txt", "offset=-1")).rejects.toThrow("offset must be");
  });

  it("pages a large listing, naming the offset that continues", async () => {
    const names = Array.from({ length: 3000 }, (_, i) => `dir/${"n".repeat(40)}-${i}.txt`);
    writeFileSync(
      join(ctx.workspace, "many.zip"),
      makeZip(names.map((name) => ({ name, data: Buffer.alloc(0) }))),
    );
    const seen: string[] = [];
    let offset = 0;
    for (;;) {
      const text = await read("many.zip", `offset=${offset}`);
      expect(frame(text)).toBeLessThanOrEqual(65536 - 4096);
      const lines = text.split("\n");
      const cut = /continue with \?offset=(\d+)\]$/u.exec(lines.at(-1) ?? "");
      seen.push(...lines.filter((line) => line.endsWith(".txt")).map((line) => line.trim()));
      if (!cut) break;
      expect(Number(cut[1])).toBe(seen.length);
      offset = Number(cut[1]);
    }
    expect(seen).toHaveLength(3000);
    expect(seen[2999]).toContain("-2999.txt");
  });

  it("cuts an oversized database reply with a notice instead of overflowing", async () => {
    const text = await read(
      "shop.db",
      `q=${encodeURIComponent("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1000) SELECT x, replace(hex(zeroblob(100)), '0', 'é') AS pad FROM n")}&limit=1000`,
    );
    expect(frame(text)).toBeLessThanOrEqual(65536 - 4096);
    expect(text).toContain("[reply cut at about");
  });
});

describe("@reader-formats reads leave the workspace unchanged", () => {
  it("opens a WAL-mode database without creating -shm or touching the -wal or the file", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const live = join(ctx.workspace, "live.db");
    const db = new DatabaseSync(live);
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(a); INSERT INTO t VALUES (7);");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO t VALUES (8);");
    // A copy made while the writer is open has a hot -wal and no -shm, as after a crash.
    const path = join(ctx.workspace, "wal.db");
    copyFileSync(live, path);
    copyFileSync(`${live}-wal`, `${path}-wal`);
    db.close();
    const before = [readFileSync(path), readFileSync(`${path}-wal`)];
    const names = readdirSync(ctx.workspace).filter((name) => name.startsWith("wal.db"));
    expect(await read("wal.db/t")).toContain("a\n7");
    expect(await read("wal.db", "q=SELECT count(*) AS n FROM t")).toMatch(/^n\n\d$/u);
    expect(readdirSync(ctx.workspace).filter((name) => name.startsWith("wal.db"))).toEqual(names);
    expect([readFileSync(path), readFileSync(`${path}-wal`)]).toEqual(before);
  });
});

describe("@reader-formats closes the file when a read stops early", () => {
  it("releases the file for a deflated zip entry and a tar.gz entry", async () => {
    const noise = Buffer.alloc(1_000_000);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    writeFileSync(
      join(ctx.workspace, "noise.zip"),
      makeZip([{ name: "n.txt", data: Buffer.from(noise.toString("base64")), deflate: true }]),
    );
    const tarPath = join(ctx.workspace, "noise.tar");
    writeFileSync(join(ctx.workspace, "noise.txt"), noise.toString("base64"));
    await create({ cwd: ctx.workspace, file: tarPath, portable: true }, ["noise.txt"]);
    writeFileSync(join(ctx.workspace, "noise.tgz"), gzipSync(readFileSync(tarPath)));
    for (const [file, entry] of [
      ["noise.zip", "n.txt"],
      ["noise.tgz", "noise.txt"],
    ] as const)
      for (let i = 0; i < 5; i++) {
        const path = join(ctx.workspace, file);
        const member = await readMember(path, statSync(path).size, entry, 10);
        expect(member.more).toBe(true);
      }
    const archives = ["noise.zip", "noise.tgz"].map((name) => join(ctx.workspace, name));
    await eventually(() => expect(heldOpen(archives)).toBe(0));
  });
});

describe("@reader-formats finds a file below the workspace root or a dot path", () => {
  it("resolves ./a.zip/x and dir/../a.zip/x, and still refuses to leave", async () => {
    expect(await read("./a.zip/top.txt")).toBe("top\n");
    expect(await read("pack/../a.zip/top.txt")).toBe("top\n");
    expect(await read("pack/inner/../../a.zip/top.txt")).toBe("top\n");
    await expect(read("pack/../../outside.zip/top.txt")).rejects.toThrow("inside the workspace");
    await expect(runTool(ctx, "json.query", { path: "." })).rejects.toThrow("Not a regular file");
  });
});

describe("@reader-formats refuses hostile zip64 files", () => {
  const hostile: [string, (zip: Buffer) => void, string][] = [
    ["a bad locator", (z) => z.writeUInt32LE(0, layout(z).locator), "locator"],
    ["a bad wide end record", (z) => z.writeUInt32LE(0, layout(z).wideEnd), "bad end-of-central"],
    [
      "a directory offset past the file",
      (z) => z.writeBigUInt64LE(BigInt(z.length), layout(z).wideEnd + 48),
      "out of range",
    ],
    [
      "a directory length past the file",
      (z) => z.writeBigUInt64LE(BigInt(z.length), layout(z).wideEnd + 40),
      "out of range",
    ],
    [
      "a directory over 64 MiB",
      (z) => z.writeBigUInt64LE(BigInt(65 * 1024 * 1024), layout(z).wideEnd + 40),
      "out of range",
    ],
    [
      "a size too large for a number",
      (z) => z.writeBigUInt64LE(2n ** 63n, layout(z).extra + 4),
      "out of range",
    ],
    [
      "no extra field for the wide sizes",
      (z) => z.writeUInt16LE(0, layout(z).directory + 30),
      "missing size",
    ],
  ];

  it("reads the well-formed control", async () => {
    writeFileSync(join(ctx.workspace, "ok64.zip"), sample());
    expect(await read("ok64.zip/top.txt")).toBe("top\n");
  });

  it.each(hostile)("refuses %s, and the tools answer unsupported", async (name, damage, reason) => {
    const zip = sample();
    damage(zip);
    const file = `bad64-${name.replaceAll(" ", "-")}.zip`;
    writeFileSync(join(ctx.workspace, file), zip);
    await expect(read(`${file}/top.txt`)).rejects.toThrow(reason);
    for (const [tool, input] of [
      ["archive.list", { path: file }],
      ["archive.read", { path: file, entry: "top.txt" }],
    ] as const)
      expect(await runTool(ctx, tool, input)).toMatchObject({ kind: "unsupported" });
  });

  it("refuses a local header past the end of the file, but still lists", async () => {
    const zip = sample();
    zip.writeBigUInt64LE(BigInt(zip.length + 100), layout(zip).extra + 4 + 16);
    writeFileSync(join(ctx.workspace, "bad-local.zip"), zip);
    expect(await read("bad-local.zip")).toContain("top.txt");
    await expect(read("bad-local.zip/top.txt")).rejects.toThrow("bad local header");
    expect(
      await runTool(ctx, "archive.read", { path: "bad-local.zip", entry: "top.txt" }),
    ).toMatchObject({ kind: "unsupported" });
  });
});
