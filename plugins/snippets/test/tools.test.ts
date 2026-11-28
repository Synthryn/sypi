import { basename } from "node:path";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const save = (t: ReturnType<typeof app>, over: Record<string, unknown> = {}) =>
  t.call("snippets.save", {
    name: "standup",
    folder: "work",
    body: "Done: {{done}}\nToday: {{today|tests}}\nOn {{date}} in {{workspace}}",
    tags: ["daily"],
    description: "Daily note",
    ...over,
  });

it("the model saves, lists and reads back a snippet with its variables filled", async () => {
  const root = folder();
  const t = app(root);
  expect(await save(t)).toMatchObject({ status: "done", summary: "Saved “work/standup”." });
  const listed = await t.call("snippets.list", { query: "daily" });
  expect(listed).toMatchObject({
    count: 1,
    columns: ["Name", "Folder", "Tags", "Description"],
    rows: [["standup", "work", "daily", "Daily note"]],
  });
  const got = await t.call("snippets.get", { name: "standup", values: ["done=shipped"] });
  expect(got).toMatchObject({
    ref: "work/standup",
    variables: ["done", "today"],
    missing: [],
    text: `Done: shipped\nToday: tests\nOn 2026-11-28 in ${basename(root)}`,
  });
  const bare = await t.call("snippets.get", { name: "stand" });
  expect(bare).toMatchObject({ missing: ["done"] });
  expect(bare["text"]).toContain("Done: {{done}}");
});

it("refuses a name that exists unless overwrite is given, and says why in the result", async () => {
  const t = app(folder());
  await save(t);
  expect(await save(t, { body: "new" })).toMatchObject({
    status: "failed",
    summary: expect.stringContaining("overwrite"),
  });
  expect(await save(t, { body: "new", overwrite: true })).toMatchObject({
    summary: "Updated “work/standup”.",
  });
  expect((await t.call("snippets.get", { name: "work/standup" }))["text"]).toBe("new");
  expect(await save(t, { name: "bad/name" })).toMatchObject({ status: "failed" });
});

it("asks which one when a name is ambiguous and fails on an unknown one", async () => {
  const t = app(folder());
  await save(t);
  await save(t, { folder: "home" });
  await expect(t.call("snippets.get", { name: "standup" })).rejects.toThrow(
    /home\/standup, work\/standup/u,
  );
  await expect(t.call("snippets.get", { name: "nothing" })).rejects.toThrow(/No snippet/u);
});

it("list is capped by the listShown setting", async () => {
  const t = app(folder(), { listShown: 2 });
  for (const name of ["a", "b", "c"]) await save(t, { name, folder: "" });
  const listed = await t.call("snippets.list", {});
  expect(listed).toMatchObject({ count: 3, truncated: true });
  expect(listed["rows"]).toHaveLength(2);
  t.nextConfig({ listShown: 3 });
  expect((await t.call("snippets.list", {}))["rows"]).toHaveLength(3);
});

it("defaultFolder places a snippet saved without one", async () => {
  const t = app(folder(), { defaultFolder: "mine" });
  expect(await save(t, { folder: "" })).toMatchObject({ summary: "Saved “mine/standup”." });
});

it("rejects settings it does not know", async () => {
  const t = app(folder(), { listShown: 0 });
  await expect(t.call("snippets.list", {})).rejects.toThrow(/listShown/u);
});
