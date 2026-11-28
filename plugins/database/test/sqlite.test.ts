import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { isPluginHostJson } from "../../../packages/protocol/src/plugin-host-contract.ts";
import { app, cleanup, engineOf, folder, refusal, shop, sqliteConnection } from "./helpers.ts";

afterEach(cleanup);
const start = (
  settings: Record<string, unknown> = {},
  connection: Record<string, unknown> = {},
) => {
  const dir = folder();
  const file = shop(dir);
  return {
    dir,
    file,
    ...app(dir, { connections: [sqliteConnection(file, connection)], ...settings }),
  };
};
const count = (file: string, table: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  } finally {
    db.close();
  }
};

describe("db.schema", () => {
  it("lists the tables and views with their columns", async () => {
    const { call } = start();
    const card = await call("db.schema", {});
    expect(card.type).toBe("schema");
    expect(card.columns).toEqual(["Table", "Kind", "Rows (estimate)", "Columns"]);
    expect(card.rows.map((row: string[]) => row.slice(0, 2))).toEqual([
      ["big_orders", "view"],
      ["customers", "table"],
      ["orders", "table"],
    ]);
    expect(card.rows[1]?.[3]).toBe("id INTEGER PK, email TEXT, name TEXT, note TEXT");
    expect(card.summary).toBe("3 tables in shop");
  });

  it("filters by name and pages through the tables", async () => {
    const { call } = start();
    expect((await call("db.schema", { filter: "ORDER" })).rows.map((r: string[]) => r[0])).toEqual([
      "big_orders",
      "orders",
    ]);
    const first = await call("db.schema", { limit: 2 });
    expect(first.rows).toHaveLength(2);
    expect(first.truncated).toBe(true);
    expect(first.text).toContain("offset 2");
    const next = await call("db.schema", { limit: 2, offset: 2 });
    expect(next.rows.map((r: string[]) => r[0])).toEqual(["orders"]);
    expect(next.truncated).toBe(false);
  });

  it("describes one table: columns, indexes, foreign keys", async () => {
    const { call } = start();
    const orders = await call("db.schema", { table: "orders" });
    expect(orders.columns).toEqual(["Column", "Type", "Null", "Default", "Key"]);
    expect(orders.rows[0]).toEqual(["id", "INTEGER", "yes", "", "PK"]);
    expect(orders.rows[1]).toEqual(["customer_id", "INTEGER", "no", "", ""]);
    expect(orders.meta).toContainEqual({
      key: "foreign key customer_id",
      value: "→ customers(id) · on delete CASCADE",
    });
    const customers = await call("db.schema", { table: "CUSTOMERS" });
    expect(customers.rows.find((r: string[]) => r[0] === "note")).toEqual([
      "note",
      "TEXT",
      "yes",
      "'none'",
      "",
    ]);
    expect(customers.meta).toContainEqual({
      key: "index customers_email",
      value: "UNIQUE (email)",
    });
  });

  it("suggests names for a table that is not there", async () => {
    const { call } = start();
    const message = await refusal(call("db.schema", { table: "order" }));
    expect(message).toContain('No table or view "order"');
    expect(message).toContain("orders");
  });
});

describe("db.query", () => {
  it("carries decimal cells as text, because host JSON has no fractions", async () => {
    const { call } = start();
    const card = await call("db.query", {
      sql: "SELECT total / 4.0 AS quarter, 0.1 + 0.2 AS sum, 1e300 AS big FROM orders WHERE id = 3",
    });
    expect(card.rows).toEqual([["7.5", "0.30000000000000004", "1e+300"]]);
    expect(isPluginHostJson(card)).toBe(true);
  });

  it("returns rows as a table with the connection named", async () => {
    const { call } = start();
    const card = await call("db.query", { sql: "SELECT id, name FROM customers ORDER BY id" });
    expect(card.type).toBe("rows");
    expect(card.columns).toEqual(["id", "name"]);
    expect(card.rows).toEqual([
      ["1", "Ada"],
      ["2", "NULL"],
      ["3", "Cy"],
    ]);
    expect(card.truncated).toBe(false);
    expect(card.meta[0]).toEqual({ key: "connection", value: "shop (sqlite)" });
    expect(card.summary).toBe("rows 1-3");
  });

  it("pages with limit and offset and names the next offset", async () => {
    const { call } = start();
    const sql = "SELECT id FROM orders ORDER BY id";
    const first = await call("db.query", { sql, limit: 10 });
    expect(first.rows.flat()).toEqual(Array.from({ length: 10 }, (_, at) => String(at + 1)));
    expect(first.truncated).toBe(true);
    expect(first.text).toContain("offset 10");
    expect(first.meta).toContainEqual({ key: "next", value: "offset 10" });
    const last = await call("db.query", { sql, limit: 10, offset: 25 });
    expect(last.rows.flat()).toEqual(["26", "27", "28", "29", "30"]);
    expect(last.truncated).toBe(false);
    expect(last.summary).toBe("rows 26-30");
    expect((await call("db.query", { sql, offset: 100 })).summary).toBe("no rows");
  });

  it("uses the rows setting as the default page and cuts a page to outputChars", async () => {
    const small = start({ rows: 4 });
    expect((await small.call("db.query", { sql: "SELECT id FROM orders" })).rows).toHaveLength(4);
    const tight = start({ outputChars: 1000, cellChars: 300 });
    const card = await tight.call("db.query", {
      sql: "SELECT printf('%0300d', id) AS wide FROM orders ORDER BY id",
      limit: 50,
    });
    expect(card.rows.length).toBeLessThan(50);
    expect(card.rows.length).toBeGreaterThan(0);
    expect(card.truncated).toBe(true);
    expect(card.text).toContain("outputChars");
    expect(card.text).toContain(`offset ${card.rows.length}`);
  });

  it("clips cells to cellChars, spells NULL as nullText and marks blobs", async () => {
    const { call } = start({ cellChars: 10, nullText: "∅" });
    const card = await call("db.query", {
      sql: "SELECT 'abcdefghijklmnopqrstuvwxyz' AS long, NULL AS nada, photo FROM orders WHERE id = 1",
    });
    expect(card.rows).toEqual([["abcdefghi…", "∅", "<blob 3 b…"]]);
  });

  it("returns an empty result with its columns", async () => {
    const { call } = start();
    const card = await call("db.query", { sql: "SELECT id, email FROM customers WHERE id > 99" });
    expect(card.columns).toEqual(["id", "email"]);
    expect(card.rows).toEqual([]);
    expect(card.summary).toBe("The query returned no rows.");
  });

  it("reports an SQL error as the message", async () => {
    const { call } = start();
    expect(await refusal(call("db.query", { sql: "SELECT nope FROM customers" }))).toContain(
      "no such column: nope",
    );
  });

  it("refuses what is not a read, and the file is untouched", async () => {
    const { call, file } = start();
    const before = readFileSync(file);
    for (const sql of [
      "DELETE FROM customers",
      "DROP TABLE orders",
      "SELECT 1; DROP TABLE orders",
      "PRAGMA writable_schema = 1",
    ])
      expect(await refusal(call("db.query", { sql }))).toBeTruthy();
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("is stopped by the database itself even if the classifier were fooled", async () => {
    const { dir, file } = start();
    const engine = engineOf(dir, { connections: [sqliteConnection(file)] });
    const window = { offset: 0, limit: 10, signal: undefined };
    for (const sql of [
      "DELETE FROM customers",
      "INSERT INTO customers (id, email) VALUES (9, 'x')",
      "DROP TABLE orders",
      "CREATE TABLE evil (a)",
    ])
      await expect(engine.read(sql, window)).rejects.toThrow(/readonly|read-only/iu);
    expect(count(file, "customers")).toBe(3);
  });

  it("stops a statement that runs past timeoutSeconds", async () => {
    const { call } = start({ timeoutSeconds: 1 });
    const slow =
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000000000) SELECT count(*) FROM n";
    const started = Date.now();
    expect(await refusal(call("db.query", { sql: slow }))).toContain("ran over 1 s");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("is stopped when the call is cancelled", async () => {
    const { call } = start();
    const controller = new AbortController();
    const slow =
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000000000) SELECT count(*) FROM n";
    const pending = refusal(call("db.query", { sql: slow }, controller.signal));
    setTimeout(() => controller.abort(), 200);
    expect(await pending).toContain("cancelled");
  });

  it("needs a connection it knows and a file that exists", async () => {
    const { call, dir } = start();
    expect(await refusal(call("db.query", { sql: "SELECT 1", connection: "other" }))).toContain(
      'No connection "other"',
    );
    const gone = app(dir, { connections: [sqliteConnection(join(dir, "missing.db"))] });
    expect(await refusal(gone.call("db.query", { sql: "SELECT 1" }))).toContain(
      "does not exist; nothing is created",
    );
    expect(existsSync(join(dir, "missing.db"))).toBe(false);
    expect(await refusal(app(dir, null).call("db.schema", {}))).toContain(
      "No database is connected",
    );
  });

  it("resolves a relative path against the workspace", async () => {
    const dir = folder();
    shop(dir, "rel.db");
    const { call } = app(dir, { connections: [{ id: "r", kind: "sqlite", path: "rel.db" }] });
    expect((await call("db.query", { sql: "SELECT count(*) FROM customers" })).rows).toEqual([
      ["3"],
    ]);
  });
});

describe("db.execute", () => {
  it("changes the data and says how many rows", async () => {
    const { call, file } = start();
    const card = await call("db.execute", {
      sql: "UPDATE orders SET total = 0 WHERE customer_id = 1",
    });
    expect(card.type).toBe("result");
    expect(card.summary).toBe("10 rows affected.");
    expect(card.count).toBe(10);
    expect(card.meta).toContainEqual({
      key: "statement",
      value: "UPDATE orders SET total = 0 WHERE customer_id = 1",
    });
    const one = await call("db.execute", {
      sql: "INSERT INTO customers (email) VALUES ('new@example.com') RETURNING id, email",
    });
    expect(one.columns).toEqual(["id", "email"]);
    expect(one.rows).toEqual([["4", "new@example.com"]]);
    expect(count(file, "customers")).toBe(4);
  });

  it("runs DDL and sees it in the next schema", async () => {
    const { call } = start();
    await call("db.execute", { sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)" });
    expect((await call("db.schema", { filter: "notes" })).rows).toHaveLength(1);
  });

  it("is refused on a read-only connection and leaves the data alone", async () => {
    const { call, file } = start({}, { readOnly: true });
    expect(await refusal(call("db.execute", { sql: "DELETE FROM customers" }))).toContain(
      "read-only in the package settings",
    );
    expect(count(file, "customers")).toBe(3);
    expect((await call("db.query", { sql: "SELECT 1 AS one" })).rows).toEqual([["1"]]);
  });

  it("takes one statement only", async () => {
    const { call, file } = start();
    expect(
      await refusal(call("db.execute", { sql: "DELETE FROM orders; DELETE FROM customers" })),
    ).toContain("One statement per call");
    expect(count(file, "orders")).toBe(30);
  });

  it("reports a failing statement without changing anything", async () => {
    const { call, file } = start();
    expect(
      await refusal(
        call("db.execute", {
          sql: "INSERT INTO customers (id, email) VALUES (1, 'dup@example.com')",
        }),
      ),
    ).toContain("UNIQUE");
    expect(count(file, "customers")).toBe(3);
    expect(statSync(file).size).toBeGreaterThan(0);
  });
});

describe("arguments", () => {
  it("refuse unknown keys and out-of-range numbers", async () => {
    const { call } = start();
    expect(await refusal(call("db.query", { sql: "SELECT 1", sudo: true }))).toContain(
      "Unknown argument sudo",
    );
    expect(await refusal(call("db.query", { sql: "SELECT 1", limit: 0 }))).toContain(
      "limit must be a whole number from 1 to 200",
    );
    expect(await refusal(call("db.query", {}))).toContain("sql is required");
    expect(await refusal(call("db.query", { sql: "SELECT 1", offset: -1 }))).toContain("offset");
  });
});
