import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const tree = () =>
  project({
    ".gitignore": "out/\n",
    "src/a.ts": "alpha needle\nbeta\nneedle needle\n",
    "src/b.md": "a Needle here\n",
    "out/c.ts": "needle\n",
  });

describe("search.text", () => {
  it("returns the matching lines with file and line, and counts the matches", async () => {
    const result = await app(tree()).tool({ query: "needle" });
    expect(result.columns).toEqual(["file", "line", "text"]);
    expect(result.rows).toEqual([
      ["src/a.ts", "1", "alpha needle"],
      ["src/a.ts", "3", "needle needle"],
      ["src/b.md", "1", "a Needle here"],
    ]);
    expect(result.count).toBe(4);
    expect(result.summary).toBe("4 matches on 3 lines in 2 files.");
    expect(result.truncated).toBe(false);
  });

  it("takes the case, word, regex and glob arguments", async () => {
    const view = app(tree());
    expect((await view.tool({ query: "needle", caseSensitive: true })).count).toBe(3);
    expect((await view.tool({ query: "need", wholeWord: true })).count).toBe(0);
    expect((await view.tool({ query: "^need", regex: true })).count).toBe(1);
    expect((await view.tool({ query: "needle", include: "*.md" })).rows).toEqual([
      ["src/b.md", "1", "a Needle here"],
    ]);
    expect((await view.tool({ query: "needle", exclude: "*.md" })).count).toBe(3);
  });

  it("is bounded by the limit and by the toolRows setting", async () => {
    const view = app(tree());
    const one = await view.tool({ query: "needle", limit: 1 });
    expect(one.rows).toHaveLength(1);
    expect(one.truncated).toBe(true);
    expect(one.summary).toMatch(/first 1 lines shown/u);
    const capped = app(tree(), { engine: "builtin", toolRows: 5 });
    expect((await capped.tool({ query: "needle", limit: 100 })).rows).toHaveLength(3);
    const tight = app(project({ "a.txt": "x\n".repeat(30) }), { engine: "builtin", toolRows: 5 });
    expect((await tight.tool({ query: "x", limit: 100 })).rows).toHaveLength(5);
  });

  it("cuts a long line to 300 characters around the match", async () => {
    const root = project({ "a.txt": `${"p".repeat(500)}needle${"q".repeat(500)}\n` });
    const [row] = (
      await app(root, { engine: "builtin", maxLineChars: 5000 }).tool({ query: "needle" })
    ).rows;
    expect(row?.[2]?.length).toBeLessThanOrEqual(300);
    expect(row?.[2]).toContain("needle");
  });

  it("explains a bad request instead of searching", async () => {
    const view = app(tree());
    await expect(view.tool({ query: "(", regex: true })).rejects.toThrow(
      /Not a valid regular expression/u,
    );
    await expect(view.tool({})).rejects.toThrow(/Type something/u);
    await expect(view.tool({ query: "x", limit: 0 })).rejects.toThrow(/limit/u);
    await expect(view.tool({ query: "x", extra: 1 })).rejects.toThrow(/Invalid input/u);
    await expect(view.tool({ query: "x", regex: "yes" })).rejects.toThrow(/true or false/u);
  });

  it("writes nothing", async () => {
    const view = app(tree());
    await view.tool({ query: "needle" });
    expect(view.writes()).toHaveLength(0);
  });
});
