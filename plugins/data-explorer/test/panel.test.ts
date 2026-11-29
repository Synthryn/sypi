import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CATALOG, ORDERS, PEOPLE } from "./fixtures.ts";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const open = async (files: Record<string, string>, config: unknown = {}, file = "people.csv") => {
  const root = project(files);
  const view = app(root, config);
  await view.command(file);
  return { root, view };
};
const rows = (view: ReturnType<typeof app>, id = "rows") =>
  view.tables().find((table) => table.nodeId === id)?.rows ?? [];
const choice = (view: ReturnType<typeof app>, id: string) =>
  view.panel().flatMap((node) => (node.kind === "choice" && node.nodeId === id ? [node] : []))[0];

it("draws the rows as a table with typed headers and numbers aligned right", async () => {
  const { view } = await open({ "people.csv": PEOPLE });
  const table = view.tables()[0];
  expect(table?.columns.map((c) => c.label)).toEqual([
    "id · int",
    "name · text",
    "age · int",
    "city · text",
    "joined · date",
    "active · bool",
    "score · number",
  ]);
  expect(table?.columns.map((c) => c.align)).toEqual([
    "right",
    "left",
    "right",
    "left",
    "left",
    "left",
    "right",
  ]);
  expect(rows(view)[2]).toEqual(["3", "Carol, Jr.", "41", "Paris", "2019-01-15", "true", "∅"]);
  expect(view.texts()).toContain("Rows 1-5 of 5");
  expect(view.frame().length).toBeLessThan(60000);
});

it("filters as the person types and explains a filter it cannot read", async () => {
  const { view } = await open({ "people.csv": PEOPLE });
  await view.type("filter", "city = paris and age > 35");
  expect(rows(view).map((r) => r[1])).toEqual(["Carol, Jr."]);
  expect(view.texts()).toContain("Rows 1-1 of 1");
  await view.type("filter", "age >");
  expect(view.texts().join(" ")).toMatch(/column operator value/u);
  await view.type("filter", "zzz");
  expect(view.texts().join(" ")).toContain("No row matches in 5 rows.");
});

it("sorts by a chosen column and flips the direction", async () => {
  const { view } = await open({ "people.csv": PEOPLE });
  await view.pick("sort", "2");
  expect(rows(view).map((r) => r[1])).toEqual([
    'Eve "E" Stone',
    "Bob",
    "Ann Lee",
    "Carol, Jr.",
    "Dan",
  ]);
  expect(view.buttons().map((b) => b.label)).toContain("ascending");
  await view.press("sort:direction");
  expect(rows(view).map((r) => r[1])).toEqual([
    "Carol, Jr.",
    "Ann Lee",
    "Bob",
    'Eve "E" Stone',
    "Dan",
  ]);
  await view.pick("sort", "-1");
  expect(rows(view)[0]?.[1]).toBe("Ann Lee");
});

it("pages through the rows and the columns, and the settings change what is drawn", async () => {
  const { view } = await open({ "people.csv": PEOPLE }, { pageRows: 2, maxColumns: 3 });
  expect(rows(view).map((r) => r[0])).toEqual(["1", "2"]);
  expect(view.tables()[0]?.columns).toHaveLength(3);
  await view.press("next");
  expect(rows(view).map((r) => r[0])).toEqual(["3", "4"]);
  expect(view.texts()).toContain("Rows 3-4 of 5");
  await view.press("next");
  expect(view.buttons().map((b) => b.nodeId)).not.toContain("next");
  await view.press("prev");
  await view.press("columns:next");
  expect(view.tables()[0]?.columns.map((c) => c.label)).toEqual([
    "city · text",
    "joined · date",
    "active · bool",
  ]);
  view.nextConfig({ pageRows: 4, maxColumns: 2, nullText: "n/a", showTypes: false, cellChars: 8 });
  await view.type("filter", "");
  expect(view.tables()[0]?.columns.map((c) => c.label)).toEqual(["city", "joined"]);
  await view.press("columns:prev");
  await view.press("columns:prev");
  expect(rows(view)[3]).toEqual(["4", "Dan"]);
  view.nextConfig({ nullText: "n/a", cellChars: 8, maxColumns: 8, showTypes: false });
  await view.type("filter", "");
  expect(rows(view)[3]?.[2]).toBe("n/a");
  expect(rows(view)[2]?.[1]).toBe("Carol, …");
});

it("shows per-column statistics and the top values of a column", async () => {
  const { view } = await open({ "people.csv": PEOPLE });
  await view.pick("view", "columns");
  const stats = rows(view, "stats");
  expect(stats[2]).toEqual(["age", "int", "4", "1", "4", "23", "41"]);
  expect(stats[3]).toEqual(["city", "text", "5", "0", "3", "Berlin", "Rome"]);
  await view.pick("detail", "3");
  expect(rows(view, "top")).toEqual([
    ["Berlin", "2"],
    ["Paris", "2"],
    ["Rome", "1"],
  ]);
  await view.pick("view", "table");
  expect(rows(view)).toHaveLength(5);
});

it("walks a JSON tree, runs path queries and opens a records path as a table", async () => {
  const { view } = await open({ "catalog.json": CATALOG }, {}, "catalog.json");
  expect(view.texts().join(" ")).toContain("$.items");
  expect(choice(view, "view")?.options.map((o) => o.id)).toEqual(["tree"]);
  expect(rows(view, "children").map((r) => r.slice(0, 2))).toEqual([
    ["meta", "object"],
    ["items", "array"],
  ]);
  await view.pick("open", "1");
  expect(view.texts()).toContain("$.items · array");
  expect(rows(view, "children")[1]).toEqual(["[1]", "object", "{3}"]);
  await view.pick("open", "2");
  expect(rows(view, "children").map((r) => r[0])).toEqual(["sku", "price", "stock"]);
  await view.press("up");
  await view.type("tquery", "$.items[?(@.price > 10)].sku");
  expect(rows(view, "qrows")).toEqual([
    ["$.items[1].sku", '"b2"'],
    ["$.items[2].sku", '"c3"'],
  ]);
  await view.type("tquery", "..eu");
  expect(rows(view, "qrows").map((r) => r[1])).toEqual(["1", "4", "0"]);
  await view.type("tquery", "$.items[");
  expect(view.texts().join(" ")).toMatch(/missing \]/u);
  await view.type("tquery", "");
  await view.press("usetable");
  expect(view.tables()[0]?.columns.map((c) => c.label)).toEqual([
    "sku · text",
    "price · int",
    "stock · text",
  ]);
  expect(rows(view)[1]).toEqual(["b2", "15", '{"eu":4,"us":2}']);
});

it("lists the data files in the workspace and opens the one chosen", async () => {
  const root = project({
    "a/orders.json": ORDERS,
    "people.csv": PEOPLE,
    "node_modules/x/y.csv": "a\n1",
    "n.txt": "x",
  });
  const view = app(root);
  await view.command();
  expect(choice(view, "file")?.options.map((o) => o.label)).toEqual([
    "a/orders.json",
    "people.csv",
  ]);
  await view.pick("file", "1");
  expect(rows(view)).toHaveLength(5);
  await view.pick("file", "0");
  expect(view.tables()[0]?.columns[0]?.label).toBe("id · int");
  view.nextConfig({ extensions: ["txt"] });
  await view.command();
  expect(choice(view, "file")?.options.map((o) => o.label)).toEqual(["n.txt"]);
});

it("says what is wrong instead of drawing nothing", async () => {
  const root = project({ "people.csv": PEOPLE, "bad.json": "{nope", "t.txt": "x" });
  const view = app(root);
  await view.command("missing.csv");
  expect(view.texts().join(" ")).toContain("does not exist");
  await view.command("t.txt");
  expect(view.texts().join(" ")).toContain("not a CSV");
  await view.command("bad.json");
  expect(view.texts().join(" ")).toContain("not valid JSON");
  view.nextConfig({ enabled: false });
  await expect(view.command("people.csv")).rejects.toThrow(/turned off/u);
});

it("picks a SQLite table and keeps its name in the title and the export", async () => {
  const root = project({});
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(root, "shop.db"));
  db.exec("CREATE TABLE a_first (x)");
  db.exec("CREATE TABLE items (id INTEGER, name TEXT)");
  db.exec("INSERT INTO items VALUES (1,'pen'),(2,'ink')");
  db.close();
  const view = app(root);
  await view.command("shop.db");
  expect(view.texts()).toContain("shop.db · a_first");
  expect(choice(view, "table")?.options.map((o) => o.id)).toEqual(["a_first", "items"]);
  await view.pick("table", "items");
  expect(view.texts()).toContain("shop.db · items");
  expect(rows(view)).toEqual([
    ["1", "pen"],
    ["2", "ink"],
  ]);
  await view.type("filter", "name ~ in");
  await view.press("export:csv");
  expect(readFileSync(join(root, "shop-items.filtered.csv"), "utf8")).toBe("id,name\n2,ink\n");
});
