import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { bundle, matching } from "../src/ops.ts";
import { parseFile, refOf, serialize, Store, StoreError, type Draft } from "../src/store.ts";
import { cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const draft = (over: Partial<Draft> = {}): Draft => ({
  name: "review",
  folder: "work/prompts",
  tags: ["pr", "review"],
  description: "Review a diff",
  language: "",
  body: "Review {{file}}\n\n- style\n- bugs",
  ...over,
});

it("keeps each snippet as a markdown file in its folder and reads it back", () => {
  const root = folder();
  const store = new Store(join(root, "s"));
  expect(store.save(draft())).toBe("created");
  const file = readFileSync(join(root, "s/work/prompts/review.md"), "utf8");
  expect(file).toBe(
    "---\ndescription: Review a diff\ntags: pr, review\n---\nReview {{file}}\n\n- style\n- bugs\n",
  );
  const [found] = store.all().snippets;
  expect(found).toMatchObject({ ...draft() });
  expect(store.find("WORK/prompts/Review")).toBeDefined();
});

it("refuses a clash, renames without leaving the old file and drops the emptied folders", () => {
  const store = new Store(join(folder(), "s"));
  store.save(draft());
  expect(() => store.save(draft({ folder: "" }), "work/prompts/review")).not.toThrow();
  expect(store.all().snippets.map(refOf)).toEqual(["review"]);
  store.save(draft({ name: "other" }));
  expect(() => store.save(draft({ name: "review", folder: "" }), "work/prompts/other")).toThrow(
    StoreError,
  );
  store.remove({ folder: "", name: "review" });
  store.remove({ folder: "work/prompts", name: "other" });
  expect(store.all().snippets).toEqual([]);
});

it("refuses names, folders, tags and texts it cannot keep, saying which", () => {
  const store = new Store(join(folder(), "s"));
  expect(() => store.save(draft({ name: "../x" }))).toThrow(/Name/u);
  expect(() => store.save(draft({ folder: "a/b/c/d" }))).toThrow(/Folder/u);
  expect(() => store.save(draft({ body: "   " }))).toThrow(/some text/u);
  expect(() => store.save(draft({ body: "x".repeat(13_000) }))).toThrow(/at most/u);
});

it("a file edited by hand is read, and one it cannot read is named, not lost", () => {
  const root = folder({
    "s/hand.md": "just text, no header\n",
    "s/bad name!.md": "x",
  });
  const store = new Store(join(root, "s"));
  const all = store.all();
  expect(all.snippets.map((snippet) => [refOf(snippet), snippet.body])).toEqual([
    ["hand", "just text, no header"],
  ]);
  expect(all.problems).toEqual(["bad name!.md"]);
});

it("exports a bundle that imports back to the same snippets", () => {
  const store = new Store(join(folder(), "s"));
  store.save(draft());
  store.save(
    draft({ name: "quick", folder: "", tags: [], description: "", body: "line\n---\nrule" }),
  );
  const text = bundle(store.all().snippets);
  const back = parseFile(text, "snippets-export.md");
  expect(back.map(refOf).toSorted()).toEqual(["quick", "work/prompts/review"]);
  expect(back.find((one) => one.name === "quick")?.body).toBe("line\n---\nrule");
  expect(back.find((one) => one.name === "review")).toMatchObject(draft());
  expect(serialize(draft(), true).startsWith("---\nname: review\nfolder: work/prompts\n")).toBe(
    true,
  );
});

it("searches every word over name, tags, description and text, and orders by the setting", () => {
  const store = new Store(join(folder(), "s"));
  store.save(draft());
  store.save(
    draft({ name: "alpha", folder: "", tags: ["x"], description: "", body: "rust review" }),
  );
  const all = store.all().snippets;
  const names = (query: string, sort: "folder" | "name" | "recent" = "folder") =>
    matching(all, { query }, sort).map(refOf);
  expect(names("review")).toEqual(["alpha", "work/prompts/review"]);
  expect(names("rust review")).toEqual(["alpha"]);
  expect(names("pr")).toEqual(["work/prompts/review"]);
  expect(matching(all, { tag: "X" }, "name").map(refOf)).toEqual(["alpha"]);
  expect(matching(all, { folder: "work" }, "name").map(refOf)).toEqual(["work/prompts/review"]);
  expect(names("", "name")).toEqual(["alpha", "work/prompts/review"]);
});
