import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { query } from "../src/pathq.ts";
import { CATALOG, PEOPLE } from "./fixtures.ts";
import { app, cleanup, project, read } from "./helpers.ts";

afterEach(cleanup);

it("exports the filtered, sorted rows to a new CSV through an approved write", async () => {
  const root = project({ "data/people.csv": PEOPLE });
  const view = app(root);
  await view.command("data/people.csv");
  await view.type("filter", "city = paris or age < 25");
  await view.pick("sort", "2");
  await view.press("export:csv");
  expect(read(root, "data/people.filtered.csv")).toBe(
    [
      "id,name,age,city,joined,active,score",
      '5,"Eve ""E"" Stone",23,Berlin,2023-02-20,false,6',
      "1,Ann Lee,34,Paris,2021-03-04,true,9.5",
      '3,"Carol, Jr.",41,Paris,2019-01-15,true,',
      "",
    ].join("\n"),
  );
  expect(view.writes()).toHaveLength(1);
  expect(view.texts().join(" ")).toContain(
    "Exported 3 rows to data/people.filtered.csv in 1 write.",
  );
  await view.press("export:csv");
  expect(existsSync(join(root, "data/people.filtered-2.csv"))).toBe(true);
  expect(read(root, "data/people.csv")).toBe(PEOPLE);
});

it("exports JSON with numbers and booleans typed, and nulls as null", async () => {
  const root = project({ "people.csv": PEOPLE });
  const view = app(root);
  await view.command("people.csv");
  await view.type("filter", "age is null or score is null");
  await view.press("export:json");
  expect(JSON.parse(read(root, "people.filtered.json"))).toEqual([
    {
      id: 3,
      name: "Carol, Jr.",
      age: 41,
      city: "Paris",
      joined: "2019-01-15",
      active: true,
      score: null,
    },
    {
      id: 4,
      name: "Dan",
      age: null,
      city: "Rome",
      joined: "2022-07-01",
      active: true,
      score: 8.25,
    },
  ]);
});

it("writes a large export in approved pieces that add up to the whole file", async () => {
  const lines = Array.from({ length: 1500 }, (_, i) => `${i},name number ${i},${i % 7}`);
  const root = project({ "big.csv": `id,name,k\n${lines.join("\n")}\n` });
  const view = app(root, { exportChunkKiB: 1, exportMaxKiB: 200 });
  await view.command("big.csv");
  await view.press("export:csv");
  const written = read(root, "big.filtered.csv");
  expect(written).toBe(`id,name,k\n${lines.join("\n")}\n`);
  expect(view.writes().length).toBeGreaterThan(20);
  expect(view.writes()[0]).toMatchObject({ expectedDigest: null });
  expect(view.writes()[1]).toMatchObject({
    expectedDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
  });
});

it("stops at the export limits and says how many rows were left out", async () => {
  const lines = Array.from({ length: 300 }, (_, i) => `${i},name number ${i}`);
  const root = project({ "big.csv": `id,name\n${lines.join("\n")}\n` });
  const view = app(root, { exportMaxKiB: 1 });
  await view.command("big.csv");
  await view.press("export:json");
  const exported = JSON.parse(read(root, "big.filtered.json")) as unknown[];
  expect(exported.length).toBeGreaterThan(10);
  expect(exported.length).toBeLessThan(60);
  expect(view.texts().join(" ")).toMatch(/matching rows left out/u);
  view.nextConfig({ exportMaxRows: 5, exportMaxKiB: 96 });
  await view.press("export:csv");
  expect(read(root, "big.filtered.csv").trim().split("\n")).toHaveLength(6);
});

it("leaves what was written and says so when a write is refused", async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `${i},name number ${i}`);
  const root = project({ "big.csv": `id,name\n${lines.join("\n")}\n` });
  const view = app(root, { exportChunkKiB: 1, exportMaxKiB: 50 }, { deny: "big.filtered.csv" });
  await view.command("big.csv");
  await view.press("export:csv");
  expect(view.texts().join(" ")).toMatch(
    /Export stopped after 0 of \d+ pieces .* was not created/u,
  );
  expect(existsSync(join(root, "big.filtered.csv"))).toBe(false);
});

it("exports into the folder from the settings and refuses one outside the workspace", async () => {
  const root = project({ "people.csv": PEOPLE, "out/keep.txt": "x" });
  const view = app(root, { exportDirectory: "out" });
  await view.command("people.csv");
  await view.press("export:csv");
  expect(existsSync(join(root, "out/people.filtered.csv"))).toBe(true);
  view.nextConfig({ exportDirectory: "../elsewhere" });
  await expect(view.command("people.csv")).rejects.toThrow(/inside the workspace/u);
});

it("exports from a JSON records path, nested values as JSON text", async () => {
  const root = project({ "catalog.json": CATALOG });
  const view = app(root);
  await view.command("catalog.json $.items");
  await view.press("export:csv");
  expect(readFileSync(join(root, "catalog.filtered.csv"), "utf8").split("\n")[1]).toBe(
    'a1,5,"{""eu"":1,""us"":0}"',
  );
});

it("evaluates path queries: keys, indexes, slices, wildcards, descent and filters", () => {
  const value = JSON.parse(CATALOG);
  const at = (path: string) => query(value, path).map((hit) => hit.value);
  expect(at("$.meta.version")).toEqual([3]);
  expect(at("items[-1].sku")).toEqual(["c3"]);
  expect(at("$.items[0:2].sku")).toEqual(["a1", "b2"]);
  expect(at('$["items"][*].price')).toEqual([5, 15, 25]);
  expect(at("$.items[*].stock.*")).toEqual([1, 0, 4, 2, 0, 9]);
  expect(at("$..us")).toEqual([0, 2, 9]);
  expect(at("$.items[?(@.price >= 15)].sku")).toEqual(["b2", "c3"]);
  expect(at("$.items[?(@.sku ~ B)].price")).toEqual([15]);
  expect(at("$.items[?@.stock.us]")).toHaveLength(3);
  expect(at("$.items[?@.nope]")).toEqual([]);
  expect(at("$.nothing.here")).toEqual([]);
  expect(query(value, "$.items[*].sku")[2]?.path).toBe("$.items[2].sku");
  expect(() => query(value, "$.items[")).toThrow(/missing \]/u);
  expect(() => query(value, "$.items[abc]")).toThrow(/cannot read/u);
});
