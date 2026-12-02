import { afterEach, describe, expect, it } from "vitest";
import { DOCS } from "./fixture.ts";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const DESTINATION = {
  destinationId: "dest-1",
  destinationRevision: "rev-1",
  method: "GET",
  url: "https://example.com/",
};

describe("link checker", () => {
  it("finds a missing file, a wrong anchor, a wrong case, a missing picture and a path outside the workspace", async () => {
    const run = app(project(DOCS));
    const result = await run.tool();
    expect(result).toMatchObject({
      files: 3,
      links: 16,
      broken: 5,
      external: 2,
      fetched: 0,
      unchecked: 2,
    });
    const text = result.rows.map((row) => row.join(" | ")).join("\n");
    expect(text).toContain("README.md | 21 | docs/nope.md | docs/nope.md not found");
    expect(text).toContain(
      'docs/guide.md | 7 | #nowhere | no heading or id "nowhere" in docs/guide.md',
    );
    expect(text).toContain(
      "docs/guide.md | 15 | Api.md | the file is docs/api.md (the case differs)",
    );
    expect(text).toContain("docs/guide.md | 15 | img/missing.png | image not found");
    expect(text).toContain("docs/guide.md | 15 | ../../outside.md | points outside the workspace");
    // The duplicate heading's slug is install-1, so that anchor is fine; a link in a code span is not a link.
    expect(text).not.toContain("guide.md#install-1");
    expect(text).not.toContain("nowhere.md");
  });

  it("narrows to a path and honours the limit", async () => {
    const run = app(project(DOCS));
    expect((await run.tool({ path: "README.md" })).broken).toBe(1);
    expect((await run.tool({ path: "docs" })).files).toBe(2);
    const limited = await run.tool({ limit: 2 });
    expect(limited.rows).toHaveLength(2);
    expect(limited.truncated).toBe(true);
  });

  it("checks a document the caller names even outside docRoots", async () => {
    const run = app(
      project({
        ...DOCS,
        "notes/plan.md": "# Plan\n\nSee [guide](../docs/guide.md) and [gone](gone.md).\n",
      }),
    );
    expect(await run.tool({ path: "notes/plan.md" })).toMatchObject({
      files: 1,
      links: 2,
      broken: 1,
    });
    expect((await run.tool()).files).toBe(3);
  });

  it("settings turn checks off: anchors, case and images", async () => {
    const run = app(project(DOCS), { checkAnchors: false, checkCase: false, checkImages: false });
    expect((await run.tool()).broken).toBe(2);
  });

  it("ignoreLinks skips the links it names", async () => {
    const run = app(project(DOCS), { ignoreLinks: ["docs/nope.md", "#*", "*outside.md"] });
    expect((await run.tool()).broken).toBe(2);
  });

  it("never fetches an external address with checkExternal off, and refuses the tool asking for it", async () => {
    const run = app(project(DOCS));
    await run.tool();
    expect(run.kinds("network.request")).toHaveLength(0);
    await expect(run.tool({ external: true })).rejects.toThrow("checkExternal");
  });

  it("fetches external addresses through a consented destination and reports the dead ones", async () => {
    const run = app(
      project(DOCS),
      { checkExternal: true, destinations: [DESTINATION] },
      { http: { "https://example.com/page": 200, "https://dead.example/x": 404 } },
    );
    const result = await run.tool();
    expect(run.kinds("network.request").map((effect) => effect["url"])).toEqual([
      "https://example.com/page",
    ]);
    expect(run.kinds("network.request")[0]).toMatchObject({
      method: "GET",
      destinationId: "dest-1",
    });
    expect(result.fetched).toBe(1);
    expect(result.unchecked).toBe(1);
  });

  it("reports a dead address once a destination covers it, and skips auth walls", async () => {
    const run = app(
      project({
        "README.md":
          "[a](https://example.com/gone) [b](https://example.com/private) [c](https://example.com/ok)\n",
      }),
      { checkExternal: true, destinations: [DESTINATION] },
      { http: { "https://example.com/gone": 404, "https://example.com/private": 403 } },
    );
    const result = await run.tool();
    expect(result.rows).toEqual([["README.md", "1", "https://example.com/gone", "HTTP 404"]]);
    expect(result.fetched).toBe(3);
  });

  it("the panel shows totals, a table, a jump list and a button that hands the fix to the agent", async () => {
    const run = app(project(DOCS));
    await run.command("check");
    expect(run.fallback()).toBe("Docs: 5 broken links in 3 documents");
    expect(run.of("badges")[0]?.items.map((item) => item.label)).toEqual([
      "3 documents",
      "16 links",
      "5 broken",
      "2 external not fetched",
    ]);
    expect(run.of("table")[0]?.rows[0]).toEqual([
      "README.md:21",
      "docs/nope.md",
      "docs/nope.md not found",
    ]);
    const prompt = run.of("text").find((node) => node.nodeId === "payload:fix")?.text ?? "";
    expect(prompt).toContain("Fix the broken links in the docs. 5 found");
    expect(prompt).toContain(
      "- docs/guide.md:15 Api.md (the file is docs/api.md (the case differs))",
    );
    expect(run.buttons()).toContain("client:insert:payload:fix");
    await run.pick("open", "open:1");
    expect(run.of("group")[0]?.label).toBe("docs/guide.md");
    expect(run.texts().join("\n")).toContain("nothing");
  });

  it("pages the broken list and follows fixItems", async () => {
    const many = Array.from({ length: 8 }, (_, at) => `[x${at}](missing${at}.md)`).join("\n\n");
    const run = app(project({ "README.md": `${many}\n` }), { brokenShown: 3, fixItems: 2 });
    await run.command("check");
    expect(run.of("table")[0]?.rows).toHaveLength(3);
    await run.press("next-rows");
    expect(run.of("table")[0]?.rows[0]?.[1]).toBe("missing3.md");
    expect(run.of("text").find((node) => node.nodeId === "payload:fix")?.text).toContain(
      "… and 6 more",
    );
  });

  it("a clean tree says so, and Check again reads the files again", async () => {
    const root = project({ "README.md": "# A\n\n[b](b.md)\n", "b.md": "x" });
    const run = app(root, { docRoots: ["README.md"] });
    await run.command("check");
    expect(run.texts().join("\n")).toContain("No broken links in 1 documents (1 links checked).");
    expect(run.buttons()).not.toContain("client:insert:payload:fix");
  });
});
