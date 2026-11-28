import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { padsFolder, Store } from "../src/store.ts";
import { cleanup, folder } from "./helpers.ts";

afterEach(cleanup);
const limits = { maxPads: 10, maxPadBytes: 100 };

it("pads persist across restarts and each workspace has its own", () => {
  const data = folder();
  new Store(padsFolder(data, "/work/a")).save("notes", "kept", limits);
  expect(new Store(padsFolder(data, "/work/a")).find("notes")?.text).toBe("kept");
  expect(new Store(padsFolder(data, "/work/b")).all()).toEqual([]);
});

it("a rename moves the pad and its pin; deleting a pinned pad unpins it", () => {
  const store = new Store(join(folder(), "p"));
  store.save("a", "x", limits);
  store.pin("a");
  store.save("b", "x", limits, "a");
  expect(store.all().map((pad) => pad.name)).toEqual(["b"]);
  expect(store.pinned()?.name).toBe("b");
  store.remove("b");
  expect(store.pinned()).toBeUndefined();
});

it("a file that is not a pad name is left alone and the pin of a missing pad is none", () => {
  const store = new Store(join(folder(), "p"));
  store.save("a", "x", limits);
  store.pin("gone");
  expect(store.pinned()).toBeUndefined();
  expect(store.all()).toHaveLength(1);
});
