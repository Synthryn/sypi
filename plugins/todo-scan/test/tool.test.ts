import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const FILES = {
  "src/a.ts": "// TODO: wire the cache\n// FIXME: crashes on empty input\n",
  "lib/b.py": "# TODO: port to async\n",
};

describe("todos.scan", () => {
  it("returns a table with tag, place, text, age and author", async () => {
    const run = app(project({ "a.ts": "// FIXME: old bug\n" }, { date: "2026-03-01T00:00:00Z" }));
    const result = await run.call({});
    expect(result).toMatchObject({ type: "todos", count: 1, truncated: false });
    expect(result.rows).toEqual([["FIXME", "a.ts:1", "old bug", "3 mo", "Ada"]]);
  });

  it("narrows by tag, path prefix and text, and caps the rows", async () => {
    const run = app(project(FILES));
    expect((await run.call({ tag: "FIXME" })).rows.map((row) => row[1])).toEqual(["src/a.ts:2"]);
    expect((await run.call({ path: "lib/" })).rows.map((row) => row[1])).toEqual(["lib/b.py:1"]);
    expect((await run.call({ filter: "cache" })).count).toBe(1);
    const capped = await run.call({ limit: 1 });
    expect(capped).toMatchObject({ count: 3, truncated: true });
    expect(capped.rows).toHaveLength(1);
    run.nextConfig({ toolRows: 5 });
    expect((await run.call({ limit: 100 })).rows).toHaveLength(3);
  });

  it("says so when nothing is found, and refuses bad input", async () => {
    const run = app(project({ "a.ts": "export {};\n" }));
    expect((await run.call({})).summary).toMatch(/No markers found in 1 file/u);
    await expect(run.call({ nope: 1 })).rejects.toThrow(/Invalid input/u);
    await expect(run.call({ limit: 0 })).rejects.toThrow(/limit/u);
  });
});
