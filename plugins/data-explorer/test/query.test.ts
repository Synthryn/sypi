import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { openDataset } from "../src/dataset.ts";
import { run, statistics } from "../src/query.ts";
import { CATALOG, EVENTS, ORDERS, PEOPLE } from "./fixtures.ts";
import { app, cleanup, project, settings } from "./helpers.ts";

afterEach(cleanup);

const names = (rows: string[][]) => rows.map((row) => row[0]);

it("infers a type per column from the rows", async () => {
  const root = project({ "people.csv": PEOPLE });
  const data = await openDataset(root, "people.csv", "", DEFAULTS);
  expect(data.schema.columns).toEqual(["id", "name", "age", "city", "joined", "active", "score"]);
  expect(data.schema.kinds).toEqual([
    "integer",
    "string",
    "integer",
    "string",
    "date",
    "boolean",
    "number",
  ]);
});

it("filters with column operator value conditions", async () => {
  const root = project({ "people.csv": PEOPLE });
  const { tool } = app(root);
  const ask = async (filter: string) =>
    names((await tool({ file: "people.csv", filter, columns: ["name"] })).rows);
  expect(await ask("age > 25")).toEqual(["Ann Lee", "Bob", "Carol, Jr."]);
  expect(await ask("age>=28 and city = paris")).toEqual(["Ann Lee", "Carol, Jr."]);
  expect(await ask('name ~ "e "')).toEqual(['Eve "E" Stone']);
  expect(await ask("name ^= e")).toEqual(['Eve "E" Stone']);
  expect(await ask("age is null")).toEqual(["Dan"]);
  expect(await ask("age is not null and active = true")).toEqual(["Ann Lee", "Carol, Jr."]);
  expect(await ask("joined >= 2022-01-01")).toEqual(["Dan", 'Eve "E" Stone']);
  expect(await ask("score < 8 or city = Rome")).toEqual(["Bob", "Dan", 'Eve "E" Stone']);
  expect(await ask("berlin")).toEqual(["Bob", 'Eve "E" Stone']);
  expect(await ask("score != 7 and score > 8")).toEqual(["Ann Lee", "Dan"]);
});

it("compares numbers as numbers and says which column is unknown", async () => {
  const root = project({ "people.csv": PEOPLE });
  const { tool } = app(root);
  expect((await tool({ file: "people.csv", filter: "age > 9" })).count).toBe(4);
  expect((await tool({ file: "people.csv", filter: "age = abc" })).count).toBe(0);
  await expect(tool({ file: "people.csv", filter: "height > 1" })).rejects.toThrow(
    /No column "height"/u,
  );
  await expect(tool({ file: "people.csv", filter: 'name = "x' })).rejects.toThrow(
    /unclosed quote/u,
  );
  await expect(tool({ file: "people.csv", filter: "age > 1 and" })).rejects.toThrow(
    /empty condition/u,
  );
});

it("sorts, caps the rows and reports when more match", async () => {
  const root = project({ "people.csv": PEOPLE });
  const { tool } = app(root);
  const sorted = await tool({
    file: "people.csv",
    sort: "age desc",
    columns: ["name", "age"],
    limit: 2,
  });
  expect(sorted.rows).toEqual([
    ["Carol, Jr.", "41"],
    ["Ann Lee", "34"],
  ]);
  expect(sorted.truncated).toBe(true);
  expect(sorted.summary).toContain("5 rows match");
  expect(
    names((await tool({ file: "people.csv", sort: "-age", columns: ["name"] })).rows).at(-1),
  ).toBe("Dan");
  expect(names((await tool({ file: "people.csv", sort: "city", columns: ["name"] })).rows)[0]).toBe(
    "Bob",
  );
});

it("reads JSON arrays, JSON Lines and nested values, and SQLite tables", async () => {
  const root = project({ "orders.json": ORDERS, "events.jsonl": EVENTS, "catalog.json": CATALOG });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(root, "shop.db"));
  db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, price REAL, photo BLOB)");
  db.exec("INSERT INTO items VALUES (1,'pen',1.5,x'0102'),(2,'ink',7.25,NULL),(3,'pad',3,NULL)");
  db.exec("CREATE TABLE empty_t (a)");
  db.close();
  const { tool } = app(root);
  const orders = await tool({ file: "orders.json", filter: "customer = ann and total > 20" });
  expect(orders.columns).toEqual(["id", "customer", "total", "tags", "ship"]);
  expect(orders.rows).toEqual([["3", "ann", "40", "∅", '{"city":"Paris","zip":"75002"}']]);
  expect(
    (await tool({ file: "events.jsonl", filter: "kind = login" })).rows.map((r) => r.at(-1)),
  ).toEqual(["∅", "10.0.0.1"]);
  const items = await tool({ file: "shop.db", table: "items", filter: "price > 2", sort: "price" });
  expect(items.rows.map((row) => row[1])).toEqual(["pad", "ink"]);
  expect((await tool({ file: "shop.db", table: "items", filter: "name = pen" })).rows[0]?.[3]).toBe(
    "<blob 2 bytes>",
  );
  expect(
    (await tool({ file: "catalog.json", table: "$.items", filter: "price >= 15" })).count,
  ).toBe(2);
  await expect(tool({ file: "shop.db", table: "nope" })).rejects.toThrow(/Tables: empty_t, items/u);
  await expect(tool({ file: "catalog.json" })).rejects.toThrow(/\$\.items/u);
});

it("keeps files inside the workspace and to data files", async () => {
  const root = project({ "notes.txt": "a,b\n1,2\n", "people.csv": PEOPLE });
  const { tool } = app(root);
  await expect(tool({ file: "../secret.csv" })).rejects.toThrow(
    /outside the workspace|does not exist/u,
  );
  await expect(tool({ file: "/etc/hosts" })).rejects.toThrow(/outside the workspace/u);
  await expect(tool({ file: "notes.txt" })).rejects.toThrow(/not a CSV/u);
  await expect(tool({ file: "people.csv", surprise: 1 })).rejects.toThrow(/Invalid input/u);
});

it("counts, pages and cuts large files without holding them", async () => {
  const rows = Array.from({ length: 150_000 }, (_, i) => `${i},user${i},${i % 97}`);
  const root = project({ "big.csv": `id,name,bucket\n${rows.join("\n")}\n` });
  const data = await openDataset(root, "big.csv", "", settings());
  const answer = await run(data, { filter: "bucket = 7", offset: 40, limit: 3 }, settings());
  expect(answer.matches).toBe(Math.ceil((150_000 - 7) / 97));
  expect(answer.rows.map((row) => row[0])).toEqual(["3887", "3984", "4081"]);
  const cut = await run(data, { filter: "", offset: 0, limit: 1 }, settings({ maxScanRows: 1000 }));
  expect(cut).toMatchObject({ scanned: 1000, matches: 1000, cut: true });
  const sorted = await run(
    data,
    { filter: "", sort: { column: 2, descending: true }, offset: 0, limit: 2 },
    settings(),
  );
  expect(sorted.rows.map((row) => row[2])).toEqual(["96", "96"]);
  expect(sorted.rows.map((row) => row[0])).toEqual(["96", "193"]);
});

it("collects count, nulls, min, max, distinct and top values per column", async () => {
  const root = project({ "people.csv": PEOPLE });
  const data = await openDataset(root, "people.csv", "", DEFAULTS);
  const { columns, rows } = await statistics(data, DEFAULTS);
  expect(rows).toBe(5);
  const [id, , age, city, joined, , score] = columns;
  expect(age).toMatchObject({ count: 5, nulls: 1, min: "23", max: "41", distinct: 4 });
  expect(city?.top).toEqual([
    { value: "Berlin", count: 2 },
    { value: "Paris", count: 2 },
    { value: "Rome", count: 1 },
  ]);
  expect(id).toMatchObject({ min: "1", max: "5", distinct: 5, capped: false });
  expect(joined).toMatchObject({ min: "2019-01-15", max: "2023-02-20" });
  expect(score).toMatchObject({ nulls: 1, min: "6", max: "9.5" });
  const capped = await statistics(data, settings({ distinctCap: 10 }));
  expect(capped.columns[1]).toMatchObject({ distinct: 5, capped: false });
  const tight = await statistics(data, { ...DEFAULTS, distinctCap: 2 });
  expect(tight.columns[0]).toMatchObject({ distinct: 2, capped: true });
});

it("sees a file that changed on disk", async () => {
  const root = project({ "people.csv": PEOPLE });
  const view = app(root);
  await view.command("people.csv");
  expect(view.texts().join(" ")).toContain("Rows 1-5 of 5");
  writeFileSync(join(root, "people.csv"), `${PEOPLE}6,Fay,50,Oslo,2024-01-01,true,5\n`);
  await view.type("filter", "");
  expect(view.texts().join(" ")).toContain("Rows 1-6 of 6");
});
