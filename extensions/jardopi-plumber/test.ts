/**
 * jardopi-plumber tests.
 *
 * The point of this tool is token savings: a huge nested source is ingested
 * once (never into context), and only the queried rows come back. The suite
 * proves exactly that — a large nested JSON reduces to a handful of rows whose
 * serialized size is a fraction of the raw — plus the query surface (projection,
 * WHERE, LIKE/IN/IS NULL, ORDER BY, LIMIT/OFFSET, GROUP BY aggregates), the CSV
 * path, the bounds, and that every malformed input returns a clean tool error
 * rather than throwing through.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import type { Harness, ToolResultLike } from "../../test/harness.ts";
import plumber from "./index.ts";

async function newHarness(): Promise<Harness> {
  const h = createHarness();
  await h.load(plumber);
  return h;
}

function text(res: ToolResultLike): string {
  const first = res.content[0];
  if (first === undefined || first.text === undefined) throw new Error("tool result had no text");
  return first.text;
}

function body(res: ToolResultLike): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text(res));
  if (typeof parsed !== "object" || parsed === null) throw new Error("result was not an object");
  return parsed as Record<string, unknown>;
}

function rows(res: ToolResultLike): Array<Record<string, unknown>> {
  const value = body(res)["rows"];
  if (!Array.isArray(value)) throw new Error("result had no rows array");
  return value as Array<Record<string, unknown>>;
}

/** A representative "20k-line nested API response": an envelope around records. */
function bigNestedBlob(count: number): string {
  const items = Array.from({ length: count }, (_v, i) => ({
    id: i,
    user: { name: `user${i}`, addr: { city: i % 2 === 0 ? "NYC" : "LA" } },
    active: i % 3 === 0,
    score: i * 2,
    tags: ["alpha", "beta", "gamma"],
    description: "x".repeat(120),
  }));
  return JSON.stringify({ meta: { total: count }, data: { items } });
}

describe("plumber: load + query nested JSON", () => {
  it("returns only the matching, projected rows — not the source", async () => {
    const h = await newHarness();
    const blob = bigNestedBlob(300);

    const loaded = body(await h.callTool("plumber", { op: "load", data: blob }));
    expect(loaded["loaded"]).toBe(true);
    expect(loaded["rowCount"]).toBe(300);
    // Auto-detected the nested data.items array and flattened dotted columns.
    const columns = (loaded["columns"] as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toContain("user.name");
    expect(columns).toContain("user.addr.city");

    const res = await h.callTool("plumber", {
      op: "query",
      sql: "SELECT id, user.name, user.addr.city WHERE active = true AND user.addr.city = 'NYC' LIMIT 5",
    });
    const out = rows(res);
    // Only rows where i%3==0 (active) and i%2==0 (NYC): i in {0,6,12,...}.
    expect(out.length).toBe(5);
    for (const row of out) {
      expect(row["user.addr.city"]).toBe("NYC");
      expect(Object.keys(row).toSorted()).toEqual(["id", "user.addr.city", "user.name"]);
    }
    expect(out[0]).toEqual({ id: 0, "user.name": "user0", "user.addr.city": "NYC" });
  });

  it("saves heavy tokens — the result is a fraction of the raw blob", async () => {
    const h = await newHarness();
    const blob = bigNestedBlob(300);
    await h.callTool("plumber", { op: "load", data: blob });

    const res = await h.callTool("plumber", {
      op: "query",
      sql: "SELECT id WHERE active = true LIMIT 5",
    });
    const resultSize = text(res).length;
    // The queried result is well under a twentieth of the raw source.
    expect(resultSize).toBeLessThan(blob.length / 20);
    expect(body(res)["matched"]).toBe(100); // 300/3 active, before LIMIT
    expect(body(res)["truncated"]).toBe(true); // 100 matched, only 5 returned
  });

  it("op:'schema' lists columns + row count without emitting data", async () => {
    const h = await newHarness();
    await h.callTool("plumber", { op: "load", data: bigNestedBlob(10) });
    const schema = body(await h.callTool("plumber", { op: "schema" }));
    expect(schema["rowCount"]).toBe(10);
    expect(text(await h.callTool("plumber", { op: "schema" }))).not.toContain("xxxxx");
  });
});

describe("plumber: query surface", () => {
  const cities = JSON.stringify([
    { id: 1, name: "Alice", city: "NYC", age: 30, note: null },
    { id: 2, name: "Bob", city: "LA", age: 25, note: "hi" },
    { id: 3, name: "Carol", city: "NYC", age: 40, note: null },
    { id: 4, name: "Dan", city: "SF", age: 35, note: "yo" },
  ]);

  async function loaded(): Promise<Harness> {
    const h = await newHarness();
    await h.callTool("plumber", { op: "load", data: cities });
    return h;
  }

  it("filters with IN and orders DESC with LIMIT", async () => {
    const h = await loaded();
    const out = rows(
      await h.callTool("plumber", {
        op: "query",
        sql: "SELECT name, age WHERE city IN ('NYC', 'SF') ORDER BY age DESC",
      }),
    );
    expect(out.map((r) => r["name"])).toEqual(["Carol", "Dan", "Alice"]);
  });

  it("supports LIKE (case-insensitive)", async () => {
    const h = await loaded();
    const out = rows(
      await h.callTool("plumber", { op: "query", sql: "SELECT name WHERE name LIKE 'a%'" }),
    );
    expect(out.map((r) => r["name"])).toEqual(["Alice"]);
  });

  it("collapses repeated % in LIKE so it can't backtrack catastrophically", async () => {
    const h = await loaded();
    const single = rows(
      await h.callTool("plumber", { op: "query", sql: "SELECT name WHERE name LIKE '%a%'" }),
    );
    const many = rows(
      await h.callTool("plumber", {
        op: "query",
        sql: "SELECT name WHERE name LIKE '%%%%%a%%%%%'",
      }),
    );
    // '%%%%%a%%%%%' collapses to '%a%' — identical result, linear regex.
    expect(many).toEqual(single);
  });

  it("supports IS NULL / IS NOT NULL", async () => {
    const h = await loaded();
    const nulls = rows(
      await h.callTool("plumber", { op: "query", sql: "SELECT id WHERE note IS NULL" }),
    );
    expect(nulls.map((r) => r["id"])).toEqual([1, 3]);
    const notNulls = rows(
      await h.callTool("plumber", { op: "query", sql: "SELECT id WHERE note IS NOT NULL" }),
    );
    expect(notNulls.map((r) => r["id"])).toEqual([2, 4]);
  });

  it("computes GROUP BY aggregates", async () => {
    const h = await loaded();
    const out = rows(
      await h.callTool("plumber", {
        op: "query",
        sql: "SELECT city, COUNT(*) AS n, AVG(age) AS avg_age GROUP BY city ORDER BY city ASC",
      }),
    );
    expect(out).toEqual([
      { city: "LA", n: 1, avg_age: 25 },
      { city: "NYC", n: 2, avg_age: 35 },
      { city: "SF", n: 1, avg_age: 35 },
    ]);
  });

  it("SELECT * returns every declared column", async () => {
    const h = await loaded();
    const out = rows(await h.callTool("plumber", { op: "query", sql: "SELECT * WHERE id = 2" }));
    expect(out).toEqual([{ id: 2, name: "Bob", city: "LA", age: 25, note: "hi" }]);
  });

  it("honors OFFSET", async () => {
    const h = await loaded();
    const out = rows(
      await h.callTool("plumber", {
        op: "query",
        sql: "SELECT id ORDER BY id ASC LIMIT 2 OFFSET 1",
      }),
    );
    expect(out.map((r) => r["id"])).toEqual([2, 3]);
  });
});

describe("plumber: CSV", () => {
  it("parses quoted fields, coerces numbers, and queries them", async () => {
    const h = await newHarness();
    const csv = [
      "name,age,city",
      "Alice,30,NYC",
      "Bob,25,LA",
      '"Carol, X",40,"San Francisco"',
    ].join("\n");
    const loaded = body(await h.callTool("plumber", { op: "load", data: csv, format: "csv" }));
    expect(loaded["rowCount"]).toBe(3);

    const out = rows(
      await h.callTool("plumber", {
        op: "query",
        sql: "SELECT name, city WHERE age > 28 ORDER BY age DESC",
      }),
    );
    expect(out).toEqual([
      { name: "Carol, X", city: "San Francisco" },
      { name: "Alice", city: "NYC" },
    ]);
  });

  it("auto-detects CSV vs JSON", async () => {
    const h = await newHarness();
    const csv = "a,b\n1,2\n3,4";
    const loaded = body(await h.callTool("plumber", { op: "load", data: csv }));
    expect(loaded["rowCount"]).toBe(2);
  });
});

describe("plumber: file path + rootPath", () => {
  it("loads a file by path and tabularizes an explicit rootPath", async () => {
    const h = await newHarness();
    const dir = mkdtempSync(join(tmpdir(), "plumber-src-"));
    const file = join(dir, "resp.json");
    writeFileSync(
      file,
      JSON.stringify({
        result: {
          records: [
            { k: "a", v: 1 },
            { k: "b", v: 2 },
          ],
        },
      }),
    );
    const loaded = body(
      await h.callTool("plumber", { op: "load", path: file, rootPath: "result.records" }),
    );
    expect(loaded["rowCount"]).toBe(2);
    expect(loaded["name"]).toBe("resp.json");

    const out = rows(await h.callTool("plumber", { op: "query", sql: "SELECT k WHERE v = 2" }));
    expect(out).toEqual([{ k: "b" }]);
  });
});

describe("plumber: bounds + clean errors", () => {
  it("rejects a source over the row cap with a clean error", async () => {
    const h = await newHarness();
    // 200_001 elements is over LIMITS.maxRows (200_000).
    const huge = JSON.stringify(Array.from({ length: 200_001 }, () => 0));
    const res = await h.callTool("plumber", { op: "load", data: huge });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("cap");
  });

  it("errors cleanly on malformed JSON (no throw-through)", async () => {
    const h = await newHarness();
    const res = await h.callTool("plumber", { op: "load", data: "{not json" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("JSON");
  });

  it("min/max over a large column does not overflow the call stack", async () => {
    const h = await newHarness();
    // 150k > the ~125k spread-arg ceiling that Math.min(...arr) blows.
    const big = JSON.stringify(Array.from({ length: 150_000 }, (_unused, i) => ({ v: i })));
    const load = await h.callTool("plumber", { op: "load", data: big });
    expect(load.isError).toBeFalsy();
    const out = rows(await h.callTool("plumber", { op: "query", sql: "SELECT max(v), min(v)" }));
    expect(out[0]?.["max_v"]).toBe(149_999);
    expect(out[0]?.["min_v"]).toBe(0);
  });

  it("errors cleanly on malformed SQL", async () => {
    const h = await newHarness();
    await h.callTool("plumber", { op: "load", data: '[{"a":1}]' });
    const res = await h.callTool("plumber", { op: "query", sql: "SELECT a WHRE a = 1" });
    expect(res.isError).toBe(true);
  });

  it("errors on an unknown column", async () => {
    const h = await newHarness();
    await h.callTool("plumber", { op: "load", data: '[{"a":1}]' });
    const res = await h.callTool("plumber", { op: "query", sql: "SELECT nope" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("unknown column");
  });

  it("errors when a rootPath does not resolve", async () => {
    const h = await newHarness();
    const res = await h.callTool("plumber", {
      op: "load",
      data: '{"a":1}',
      rootPath: "b.c",
    });
    expect(res.isError).toBe(true);
  });

  it("errors when querying with nothing loaded", async () => {
    const h = await newHarness();
    const res = await h.callTool("plumber", { op: "query", sql: "SELECT a" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("no table loaded");
  });

  it("rejects JOIN and other out-of-subset SQL", async () => {
    const h = await newHarness();
    await h.callTool("plumber", { op: "load", data: '[{"a":1}]' });
    const res = await h.callTool("plumber", {
      op: "query",
      sql: "SELECT a FROM t JOIN u ON t.a = u.a",
    });
    expect(res.isError).toBe(true);
  });
});
