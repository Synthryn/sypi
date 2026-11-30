import { describe, expect, it } from "vitest";
import { matchesToolSchema } from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { DB, PAGE, ROW, SUB, block, page, rich } from "./fixtures.ts";
import { createHarness, failure, SETTINGS, type Route } from "./harness.ts";

const tools = manifest.tools as unknown as {
  contributionId: string;
  inputSchema: never;
  outputSchema: never;
}[];
const schemaOf = (id: string) =>
  tools.find((tool) => tool.contributionId === id) as (typeof tools)[0];
/** Every call and result is held to the schema the manifest declares for the tool. */
async function call(
  h: ReturnType<typeof createHarness>,
  id: string,
  input: Record<string, unknown>,
) {
  const tool = schemaOf(id);
  expect(matchesToolSchema(tool.inputSchema, input), `${id} input`).toBe(true);
  const out = (await h.invoke(id, input)) as Record<string, unknown>;
  expect(matchesToolSchema(tool.outputSchema, out), JSON.stringify(out).slice(0, 300)).toBe(true);
  return out;
}

const deep = (level: number) =>
  block(
    "bulleted_list_item",
    { rich_text: [rich(`level ${level}`)] },
    { id: `deep-${level}`, has_children: true },
  );
const reply = (status: number, code: string) =>
  createHarness({
    routes: [{ method: "POST", match: "/v1/search", reply: failure(status, code, "msg") }],
  });

describe("notion_search", () => {
  it("POSTs a search with the query, the kind filter, newest edit first and the page size", async () => {
    const h = createHarness();
    const out = await call(h, "notion_search", { query: "road", kind: "page", limit: 5 });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      method: "POST",
      destination: "notion-post",
      url: "https://api.notion.test/v1/search",
      body: {
        query: "road",
        filter: { property: "object", value: "page" },
        sort: { direction: "descending", timestamp: "last_edited_time" },
        page_size: 5,
      },
    });
    expect(out).toMatchObject({
      type: "notion.search",
      count: 1,
      truncated: false,
      columns: ["Title", "Type", "Edited", "Id", "Link"],
    });
    expect((out["rows"] as string[][])[0]).toEqual([
      "Roadmap",
      "page",
      "2026-11-20",
      PAGE,
      `https://www.notion.so/Roadmap-${PAGE.replaceAll("-", "")}`,
    ]);
  });

  it("pins the API version, sends JSON, and never sets Authorization (the host adds the token)", async () => {
    const h = createHarness();
    await call(h, "notion_search", {});
    expect(h.sent[0]?.headers).toEqual({
      Accept: "application/json",
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    });
    expect(h.version).toBe("2022-06-28");
  });

  it("lists the latest edits for an empty query and finds databases too", async () => {
    const h = createHarness();
    const out = await call(h, "notion_search", {});
    expect(h.sent[0]?.body).not.toHaveProperty("query");
    expect(out["summary"]).toContain("latest edits");
    expect((out["rows"] as string[][]).map((row) => row[1])).toEqual(["page", "database", "page"]);
    const only = await call(h, "notion_search", { kind: "database" });
    expect((only["rows"] as string[][])[0]?.[0]).toBe("Tasks");
  });

  it("says when there are more, and when the host cut the answer", async () => {
    const more: Route = {
      method: "POST",
      match: "/v1/search",
      reply: {
        status: 200,
        body: { object: "list", results: [], has_more: true, next_cursor: "c" },
      },
    };
    const h = createHarness({ routes: [more] });
    const out = await call(h, "notion_search", { limit: 3 });
    expect(out["notes"]).toEqual(["More than 3 match; raise limit or narrow the query."]);
    const whole = JSON.stringify(page(PAGE, "Whole"));
    const cut = `{"object":"list","results":[${whole},{"object":"page","id":"${SUB}","proper`;
    const truncated = createHarness({
      routes: [
        { method: "POST", match: "/v1/search", reply: { status: 200, body: cut, truncated: true } },
      ],
    });
    const result = await call(truncated, "notion_search", {});
    expect(result).toMatchObject({ truncated: true, count: 1 });
  });

  it("refuses a kind it does not know", async () => {
    await expect(createHarness().invoke("notion_search", { kind: "block" })).rejects.toThrow(
      /page or database/u,
    );
  });
});

describe("notion_read of a page", () => {
  it("GETs the page, then its blocks page by page, nested blocks with them", async () => {
    const h = createHarness();
    const out = await call(h, "notion_read", {
      id: `https://www.notion.so/Roadmap-${PAGE.replaceAll("-", "")}?v=abc`,
    });
    const paths = h.sent.map((entry) => `${entry.method} ${entry.path}`);
    expect(paths[0]).toBe(`GET /v1/pages/${PAGE}`);
    expect(paths[1]).toBe(`GET /v1/blocks/${PAGE}/children?page_size=25`);
    expect(paths).toContain(`GET /v1/blocks/${PAGE}/children?page_size=25&start_cursor=25`);
    expect(paths).toContain("GET /v1/blocks/b-bullet/children?page_size=25");
    expect(paths).toContain("GET /v1/blocks/b-child/children?page_size=25");
    expect(paths).toContain("GET /v1/blocks/b-table/children?page_size=25");
    // A subpage is its own page: its blocks are not part of this one.
    expect(paths.some((path) => path.includes(`/blocks/${SUB}/`))).toBe(false);
    expect(h.sent.length).toBeGreaterThan(0);
    expect(h.sent.every((entry) => entry.method === "GET")).toBe(true);
    expect(out).toMatchObject({
      type: "notion.page",
      id: PAGE,
      title: "Roadmap",
      truncated: false,
      meta: [
        { key: "Status", value: "Active" },
        { key: "Owner", value: "Ana, Bo" },
      ],
    });
    const body = out["text"] as string;
    expect(body).toContain("# Roadmap");
    expect(body).toContain("- First bullet\n  - Child bullet");
    expect(body).toContain("| Ana | 9 \\| 10 |");
  });

  it("continues a long page from an offset", async () => {
    const h = createHarness({
      settings: { ...SETTINGS, readChars: 200 },
    });
    const first = await call(h, "notion_read", { id: PAGE });
    expect((first["text"] as string).length).toBe(200);
    expect(first["truncated"]).toBe(true);
    expect((first["notes"] as string[])[0]).toContain("offset=200");
    const second = await call(h, "notion_read", { id: PAGE, offset: 200 });
    expect(first["text"]).not.toEqual(second["text"]);
  });

  it("stops at the block cap and says so; deeper nesting is noted too", async () => {
    const h = createHarness({ settings: { ...SETTINGS, readBlocks: 10 } });
    const out = await call(h, "notion_read", { id: PAGE });
    expect(h.sent[1]?.path).toBe(`/v1/blocks/${PAGE}/children?page_size=10`);
    // Nested blocks count against the same cap: what is left of it is all the next request asks for.
    expect(h.sent.slice(2).map((entry) => entry.path)).toEqual([
      "/v1/blocks/b-bullet/children?page_size=5",
      "/v1/blocks/b-child/children?page_size=4",
    ]);
    expect(out["text"]).toContain("Second bullet");
    expect(out["text"]).not.toContain("Test it");
    expect(out["truncated"]).toBe(true);
    expect((out["notes"] as string[]).join(" ")).toContain("Not all of the page was read");
  });

  it("follows nesting three levels down and notes what lies below", async () => {
    const routes: Route[] = [0, 1, 2, 3, 4].map((level) => ({
      method: "GET",
      match: `/v1/blocks/${level === 0 ? PAGE : `deep-${level - 1}`}/children`,
      reply: {
        status: 200,
        body: { object: "list", results: [deep(level)], has_more: false, next_cursor: null },
      },
    }));
    const h = createHarness({ routes });
    const out = await call(h, "notion_read", { id: PAGE });
    expect(out["text"]).toContain("level 3");
    expect(out["text"]).not.toContain("level 4");
    expect(out["truncated"]).toBe(true);
  });

  it("keeps the whole blocks of a response the host cut, and flags it", async () => {
    const whole = JSON.stringify(block("paragraph", { rich_text: [rich("Kept")] }));
    const routes: Route[] = [
      {
        method: "GET",
        match: `/v1/blocks/${PAGE}/children`,
        reply: {
          status: 200,
          body: `{"object":"list","results":[${whole},{"object":"block","id":"x","type":"paragraph","paragraph":{"rich_text":[{"plain_text":"Cu`,
          truncated: true,
        },
      },
    ];
    const out = await call(createHarness({ routes }), "notion_read", { id: PAGE });
    expect(out["text"]).toContain("Kept");
    expect(out["text"]).not.toContain("Cu");
    expect(out["truncated"]).toBe(true);
  });

  it("explains a page the integration cannot see", async () => {
    const h = createHarness({
      routes: [
        {
          method: "GET",
          match: "/v1/pages/",
          reply: failure(404, "object_not_found", "Could not find page"),
        },
      ],
    });
    await expect(h.invoke("notion_read", { id: SUB })).rejects.toThrow(
      /HTTP 404: Could not find page: Not found, or not shared with the integration/u,
    );
  });

  it("refuses text that is no id or link", async () => {
    await expect(createHarness().invoke("notion_read", { id: "my notes" })).rejects.toThrow(
      /not a Notion page or database/u,
    );
  });
});

describe("notion_read of a database", () => {
  it("falls back to the database when the id is not a page, then queries it", async () => {
    const h = createHarness();
    const out = await call(h, "notion_read", { id: DB });
    expect(h.sent.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      `GET /v1/pages/${DB}`,
      `GET /v1/databases/${DB}`,
      `POST /v1/databases/${DB}/query`,
    ]);
    expect(h.sent[2]?.body).toEqual({
      sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
      page_size: 10,
    });
    expect(out).toMatchObject({
      type: "notion.database",
      title: "Tasks",
      columns: ["Id", "Name", "Status", "Tags", "Points", "Done", "Due", "Notes", "Owner"],
    });
    expect((out["rows"] as string[][])[0]).toEqual([
      ROW,
      "Fix header",
      "In progress",
      "ui, bug",
      "3",
      "no",
      "2026-12-01 → 2026-12-05",
      "note",
      "Ana",
    ]);
  });

  const filterOf = async (input: Record<string, unknown>, h = createHarness()) => {
    await call(h, "notion_read", { id: DB, ...input });
    return h.sent.find((entry) => entry.path.endsWith("/query"))?.body["filter"];
  };

  it("asks for the database first when a filter is given, one filter per property type", async () => {
    const h = createHarness();
    expect(await filterOf({ property: "status", equals: "Done" }, h)).toEqual({
      property: "Status",
      status: { equals: "Done" },
    });
    expect(h.sent.map((entry) => entry.path)[0]).toBe(`/v1/databases/${DB}`);
    expect(await filterOf({ property: "Name", contains: "head" })).toEqual({
      property: "Name",
      title: { contains: "head" },
    });
    expect(await filterOf({ property: "Notes", equals: "x" })).toEqual({
      property: "Notes",
      rich_text: { equals: "x" },
    });
    expect(await filterOf({ property: "Tags", contains: "ui" })).toEqual({
      property: "Tags",
      multi_select: { contains: "ui" },
    });
    expect(await filterOf({ property: "Points", equals: "5" })).toEqual({
      property: "Points",
      number: { equals: 5 },
    });
    expect(await filterOf({ property: "Done", equals: "yes" })).toEqual({
      property: "Done",
      checkbox: { equals: true },
    });
    expect(await filterOf({ property: "Due", equals: "2026-12-01" })).toEqual({
      property: "Due",
      date: { equals: "2026-12-01" },
    });
    expect(await filterOf({ property: "Link", contains: "example" })).toEqual({
      property: "Link",
      url: { contains: "example" },
    });
    expect(await filterOf({ property: "Owner", contains: "u-1" })).toEqual({
      property: "Owner",
      people: { contains: "u-1" },
    });
  });

  it("refuses filters it cannot build, naming what exists", async () => {
    const h = createHarness();
    await expect(
      h.invoke("notion_read", { id: DB, property: "Nope", equals: "x" }),
    ).rejects.toThrow(/No property “Nope”\. Properties: Name, Status/u);
    await expect(
      h.invoke("notion_read", { id: DB, property: "Status", contains: "x" }),
    ).rejects.toThrow(/filter it with equals/u);
    await expect(
      h.invoke("notion_read", { id: DB, property: "Points", equals: "many" }),
    ).rejects.toThrow(/is a number/u);
    await expect(
      h.invoke("notion_read", { id: DB, property: "Related", equals: "x" }),
    ).rejects.toThrow(/not supported/u);
    await expect(h.invoke("notion_read", { id: DB, property: "Status" })).rejects.toThrow(
      /exactly one of equals or contains/u,
    );
    await expect(h.invoke("notion_read", { id: DB, equals: "x" })).rejects.toThrow(
      /need property/u,
    );
    await expect(
      h.invoke("notion_read", { id: PAGE, property: "Status", equals: "x" }),
    ).rejects.toThrow(/no rows to filter/u);
  });

  it("applies the limit and flags more rows", async () => {
    const routes: Route[] = [
      {
        method: "POST",
        match: `/v1/databases/${DB}/query`,
        reply: {
          status: 200,
          body: { object: "list", results: [], has_more: true, next_cursor: "n" },
        },
      },
    ];
    const h = createHarness({ routes });
    const out = await call(h, "notion_read", { id: DB, limit: 2 });
    expect(h.sent.at(-1)?.body).toMatchObject({ page_size: 2 });
    expect(out["notes"]).toEqual(["More than 2 rows match; raise limit or narrow the filter."]);
  });
});

describe("requests and failures", () => {
  it("names the missing destination before sending anything", async () => {
    const h = createHarness({
      settings: { ...SETTINGS, destinations: [SETTINGS.destinations[0]] },
    });
    await expect(h.invoke("notion_search", {})).rejects.toThrow(
      /No POST destination covers https:\/\/api\.notion\.test\//u,
    );
    expect(h.sent).toHaveLength(0);
  });

  it("tells a person who has not connected where to start", async () => {
    await expect(createHarness({ settings: null }).invoke("notion_search", {})).rejects.toThrow(
      /Connect an HTTP API/u,
    );
  });

  it("explains the common refusals", async () => {
    await expect(reply(401, "unauthorized").invoke("notion_search", {})).rejects.toThrow(
      /Bearer scheme/u,
    );
    await expect(reply(403, "restricted_resource").invoke("notion_search", {})).rejects.toThrow(
      /capabilities/u,
    );
    await expect(reply(429, "rate_limited").invoke("notion_search", {})).rejects.toThrow(
      /rate limit/u,
    );
  });

  it("does not trust a response the host withheld or that is not JSON", async () => {
    const withheld = createHarness({
      routes: [
        {
          method: "POST",
          match: "/v1/search",
          reply: { status: 200, body: "", withheld: "credentialed" },
        },
      ],
    });
    await expect(withheld.invoke("notion_search", {})).rejects.toThrow(/withheld/u);
    const junk = createHarness({
      routes: [{ method: "POST", match: "/v1/search", reply: { status: 200, body: "<html>" } }],
    });
    await expect(junk.invoke("notion_search", {})).rejects.toThrow(/not JSON/u);
  });

  it("holds every tool's declared schema to what the manifest says: reads are read-only", () => {
    const readOnly = tools.map((tool) => [
      tool.contributionId,
      (tool as unknown as { consent: { readOnly?: boolean } }).consent.readOnly === true,
    ]);
    expect(readOnly).toEqual([
      ["notion_search", true],
      ["notion_read", true],
      ["notion_append", false],
      ["notion_create", false],
    ]);
  });
});
