import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { changeEnv, importInto, saveRequest } from "../src/ops.ts";
import { parseHttpFile } from "../src/imports.ts";
import { Store, StoreError } from "../src/store.ts";
import { cleanup, folder } from "./helpers.ts";

afterEach(cleanup);
const run = (status: number) => ({
  method: "GET",
  url: "u",
  status,
  ms: 1,
  size: 1,
  env: "",
  kind: "json" as const,
  headers: {},
  body: "",
  truncated: false,
});

it("keeps collections, environments and requests across restarts", () => {
  const dir = join(folder(), "data");
  const store = new Store(dir);
  changeEnv(store, "shop", {
    env: "staging",
    name: "baseUrl",
    value: "https://s.test",
    activate: true,
  });
  saveRequest(store, "shop", {
    name: "list",
    method: "GET",
    url: "{{baseUrl}}/items",
    headers: {},
    body: "",
    description: "",
  });
  const again = new Store(dir);
  expect(again.collectionNames()).toEqual(["shop"]);
  expect(again.variables("shop")).toEqual({
    env: "staging",
    values: { baseUrl: "https://s.test" },
  });
  expect(again.variables("shop", "none-such").values).toEqual({});
  expect(again.collection("shop").requests["list"]?.url).toBe("{{baseUrl}}/items");
});

it("refuses variables that look like credentials and points to the destination's credential", () => {
  const store = new Store(join(folder(), "data"));
  for (const name of ["token", "apiKey", "api_key", "password", "clientSecret", "Authorization"])
    expect(() => changeEnv(store, "c", { env: "e", name, value: "x" })).toThrow(/credential/u);
  expect(store.collectionNames()).toEqual([]);
  changeEnv(store, "c", { env: "e", name: "userId", value: "7" });
  expect(store.variables("c", "e").values).toEqual({ userId: "7" });
});

it("rejects names that could reach into prototypes and over-long values", () => {
  const store = new Store(join(folder(), "data"));
  expect(() =>
    saveRequest(store, "c", {
      name: "__proto__",
      method: "GET",
      url: "u",
      headers: {},
      body: "",
      description: "",
    }),
  ).toThrow(StoreError);
  expect(() => changeEnv(store, "__proto__", { env: "e" })).toThrow(StoreError);
  expect(() => changeEnv(store, "c", { env: "e", name: "a", value: "x".repeat(2001) })).toThrow(
    StoreError,
  );
});

it("keeps the newest runs per request and drops the least recently used request histories", () => {
  const store = new Store(join(folder(), "data"));
  for (let at = 0; at < 5; at++) store.record("saved:c/a", run(200 + at), 3);
  expect(store.runs("saved:c/a").map((r) => r.status)).toEqual([202, 203, 204]);
  expect(store.runs("saved:c/a").map((r) => r.n)).toEqual([3, 4, 5]);
  for (let at = 0; at < 70; at++) store.record(`call:GET ${at}`, run(200), 1);
  expect(store.keys()).toHaveLength(60);
  expect(store.keys()).not.toContain("saved:c/a");
});

it("reports an unreadable data file instead of overwriting it", () => {
  const dir = join(folder(), "data");
  const store = new Store(dir);
  changeEnv(store, "c", { env: "e" });
  writeFileSync(join(dir, "collections.json"), "{not json");
  expect(() => store.collection("c")).toThrow("unreadable");
  expect(() => changeEnv(store, "c", { env: "e" })).toThrow("unreadable");
  // Valid JSON of the wrong shape is just as unusable, and just as untouched.
  writeFileSync(join(dir, "collections.json"), JSON.stringify({ collections: { c: { env: 1 } } }));
  expect(() => store.collection("c")).toThrow("unreadable");
  writeFileSync(join(dir, "history.json"), JSON.stringify({ runs: { k: {} } }));
  expect(() => store.runs("k")).toThrow("unreadable");
});

it("imports requests renamed on a clash, a .http file's variables and none that look like credentials", () => {
  const store = new Store(join(folder(), "data"));
  const parsed = parseHttpFile(
    "@host = https://h.test\n@token = x\n\n### a\nGET {{host}}/a\n\n### a\nHEAD {{host}}/a\n",
  );
  const first = importInto(store, "c", parsed, false);
  expect(first.names).toEqual(["a", "a 2"]);
  expect(first.notes.join(" ")).toContain("token was not imported");
  expect(first.notes.join(" ")).toContain("HEAD was imported but cannot be sent");
  expect(store.variables("c").values).toEqual({ host: "https://h.test" });
  expect(store.collection("c").env).toBe("default");
  importInto(store, "c", parsed, true);
  expect(Object.keys(store.collection("c").requests).toSorted()).toEqual(["a", "a 2"]);
});
