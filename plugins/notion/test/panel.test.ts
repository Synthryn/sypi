import { describe, expect, it } from "vitest";
import { DB, PAGE, ROW, block, rich } from "./fixtures.ts";
import { createHarness, SETTINGS, type Route } from "./harness.ts";

type H = ReturnType<typeof createHarness>;
const link = (id: string) =>
  `https://www.notion.so/Some-${id.replaceAll("-", "")}?v=${"f".repeat(32)}`;
/** A page whose blocks are `items`, served in the pages the API cursor walks. */
const page = (items: unknown[]): Route => ({
  method: "GET",
  match: `/v1/blocks/${PAGE}/children`,
  reply: (_body, path) => {
    const size = Number(/page_size=(\d+)/u.exec(path)?.[1] ?? 100);
    const from = Number(/start_cursor=(\d+)/u.exec(path)?.[1] ?? 0);
    const end = Math.min(items.length, from + size);
    return {
      status: 200,
      body: {
        object: "list",
        results: items.slice(from, end),
        has_more: end < items.length,
        next_cursor: end < items.length ? String(end) : null,
      },
    };
  },
});
const paragraph = (words: string) => block("paragraph", { rich_text: [rich(words)] });
const bigSettings = { ...SETTINGS, readBlocks: 500 };

describe("/notion", () => {
  it("lists the latest edits with a search field, each result an Open button", async () => {
    const h = createHarness();
    await h.command();
    expect(h.sent[0]).toMatchObject({
      path: "/v1/search",
      body: { sort: { direction: "descending" }, page_size: 10 },
    });
    expect(h.panelNodes("input")[0]).toMatchObject({
      nodeId: "q",
      label: "Search Notion",
      value: "",
    });
    expect(h.panelIds()).toEqual(expect.arrayContaining(["search", "open:0", "open:1", "open:2"]));
    expect(h.panel()).toContain("Results (3)");
    expect(h.panel()).toContain("Roadmap");
    expect(h.panel()).toContain("page · 2026-11-20");
    expect(h.panel()).toContain("database · 2026-11-21");
    expect(h.panel()).toContain("Save conversation");
  });

  it("searches the words, keeps them in the field, and a typed query is searched by the button", async () => {
    const h = createHarness();
    await h.command("sub page");
    expect(h.sent[0]?.body).toMatchObject({ query: "sub page" });
    expect(h.panelNodes("input")[0]?.value).toBe("sub page");
    expect(h.panel()).toContain("Results (1)");
    await h.type("q", "tasks");
    await h.press("search");
    expect(h.sent.at(-1)?.body).toMatchObject({ query: "tasks" });
    expect(h.panel()).toContain("database · 2026-11-21");
    await h.type("q", "zzz");
    await h.press("search");
    expect(h.panel()).toContain("Nothing found. Is the page shared with the integration?");
  });

  it("opens a page from a link or id as Markdown parts: headings, text, code and a table", async () => {
    const h = createHarness();
    await h.command(link(PAGE));
    expect(h.sent.map((entry) => entry.path)[0]).toBe(`/v1/pages/${PAGE}`);
    const text = h.panel();
    expect(text).toContain("[info:Page]");
    expect(text).toContain("[neutral:Edited 2026-11-20]");
    expect(text).toContain("Status: Active · Owner: Ana, Bo");
    expect(text).toContain("# Roadmap");
    expect(text).toContain("- [x] Ship it");
    expect(h.panelNodes("code")[0]).toMatchObject({
      language: "python",
      text: "print('hi')\nprint('there')",
    });
    expect(h.panelNodes("table")[0]).toMatchObject({
      columns: [{ label: "Name" }, { label: "Score" }],
      rows: [
        ["Ana", "9 | 10"],
        ["Bo", ""],
      ],
    });
    expect(h.panelIds()).toEqual(expect.arrayContaining(["append", "create-here", "close"]));
    expect(h.panelIds().some((id) => id.startsWith("client:copy:https://www.notion.so/"))).toBe(
      true,
    );
    await h.press("close");
    expect(h.panelIds()).toContain("search");
  });

  it("opens a result with its button, and a database row from the table", async () => {
    const h = createHarness();
    await h.command("roadmap");
    await h.press("open:0");
    expect(h.panel()).toContain("[info:Page]");
    await h.press("close");
    await h.command(`db ${DB}`);
    expect(h.panel()).toContain("[info:Database]");
    await h.press("row:0");
    expect(h.sent.some((entry) => entry.path === `/v1/pages/${ROW}`)).toBe(true);
    expect(h.panel()).toContain("[info:Page]");
  });

  it("puts Back and the other actions above the content of a top and a database", async () => {
    const h = createHarness();
    await h.command(link(PAGE));
    const top = h.panelIds();
    for (const id of ["close", "append", "create-here"])
      expect(top.indexOf(id), id).toBeLessThan(top.indexOf("seg-0"));
    await h.press("close");
    await h.command(`db ${DB}`);
    const db = h.panelIds();
    for (const id of ["close", "create-here"])
      expect(db.indexOf(id), id).toBeLessThan(db.indexOf("rows"));
  });

  it("without the optional node kinds the same content is plain text and the view is still valid", async () => {
    const h = createHarness({ drawn: { badges: false, code: false, table: false } });
    await h.command(PAGE);
    expect(h.panel()).toContain("Page · Edited 2026-11-20");
    expect(h.panel()).toContain("```python");
    expect(h.panel()).toContain("| Name | Score |");
    expect(h.panelNodes("code")).toHaveLength(0);
    expect(h.panelNodes("table")).toHaveLength(0);
    expect(h.panelNodes("badges")).toHaveLength(0);
    expect(h.panels.at(-1)?.required.toSorted()).toEqual(["button", "group", "text"]);
  });

  it("puts Preview after the fields of the draft form", async () => {
    const h = createHarness();
    await h.command(PAGE);
    await h.press("create-here");
    const ids = h.panelIds();
    expect(ids.indexOf("stage")).toBeGreaterThan(ids.indexOf("c-body"));
    expect(ids.indexOf("stage")).toBeGreaterThan(ids.indexOf("c-title"));
  });

  it("puts the main action first and Back last in every opened view", async () => {
    const h = createHarness();
    await h.command(PAGE);
    const buttons = () => h.panelNodes("button").map((node) => node.nodeId);
    expect(buttons()[0]).toBe("append");
    expect(buttons().indexOf("close")).toBeGreaterThan(buttons().indexOf("create-here"));
    await h.command(`db ${DB}`);
    expect(buttons()[0]).toBe("create-here");
    expect(buttons().indexOf("close")).toBeGreaterThan(0);
  });

  it("tells a person who has not connected where to start", async () => {
    const h = createHarness({ settings: null });
    await h.command("anything");
    expect(h.panel()).toContain("Connect Notion");
    expect(h.panelNodes("button").map((node) => node.nodeId)).toEqual([
      "client:connect:api https://api.notion.com notion",
      "refresh",
    ]);
    expect(h.sent).toHaveLength(0);
  });

  it("shows a failure in the panel", async () => {
    const h = createHarness();
    await h.command("db not-an-id");
    expect(h.panel()).toContain("not a Notion page or database");
    await h.command(`db ${PAGE}`);
    expect(h.panel()).toContain("That is a page, not a database.");
  });
});

describe("long pages", () => {
  const long = [
    ...Array.from({ length: 40 }, (_, at) => paragraph(`Paragraph ${at}: ${"words ".repeat(250)}`)),
    block("code", { rich_text: [rich("line\n".repeat(3000))], language: "javascript" }),
    ...Array.from({ length: 3 }, () => paragraph("tail")),
  ];

  it("splits into parts that each fit a view, with Previous and Next", async () => {
    const h = createHarness({ settings: bigSettings, routes: [page(long)] });
    await h.command(PAGE);
    expect(h.panel()).toContain("Part 1 of ");
    expect(h.panelIds()).toContain("next");
    expect(h.panelIds()).not.toContain("prev");
    const total = Number(/Part 1 of (\d+)/u.exec(h.panel())?.[1]);
    expect(total).toBeGreaterThan(3);
    const seen = new Set<string>();
    for (let part = 1; part < total; part++) {
      await h.press("next");
      expect(h.panel()).toContain(`Part ${part + 1} of ${total}`);
      expect(h.panelIds()).toContain("prev");
      seen.add(h.panel());
    }
    expect(h.panelIds()).not.toContain("next");
    expect(h.panel()).toContain("tail");
    await h.press("prev");
    expect(h.panel()).toContain(`Part ${total - 1} of ${total}`);
    expect(Math.max(...h.panels.map((entry) => entry.bytes))).toBeLessThanOrEqual(16384);
  });

  it("cuts a table that outgrows a view and says how many rows are left out", async () => {
    const rows = Array.from({ length: 200 }, (_, at) =>
      block("table_row", {
        cells: [[rich(`row ${at}`)], [rich("x".repeat(180))], [rich("y".repeat(180))]],
      }),
    );
    const table = block(
      "table",
      { table_width: 3, has_column_header: false, has_row_header: false },
      { id: "t-big", has_children: true },
    );
    const h = createHarness({
      settings: bigSettings,
      routes: [
        page([table]),
        {
          method: "GET",
          match: "/v1/blocks/t-big/children",
          reply: {
            status: 200,
            body: { object: "list", results: rows, has_more: false, next_cursor: null },
          },
        },
      ],
    });
    await h.command(PAGE);
    const [shown] = h.panelNodes("table");
    // Without a header row the labels are made up: a label may not be empty.
    expect(shown?.columns?.map((column) => column.label)).toEqual([
      "Column 1",
      "Column 2",
      "Column 3",
    ]);
    expect(((shown?.rows ?? []) as string[][]).length).toBeLessThan(64);
    expect(h.panel()).toMatch(/… \d+ more table rows are not shown/u);
    expect(Math.max(...h.panels.map((entry) => entry.bytes))).toBeLessThanOrEqual(16384);
  });

  it("keeps a page with many small blocks inside the node limits", async () => {
    const many = Array.from({ length: 120 }, (_, at) =>
      at % 2 === 0
        ? block("code", { rich_text: [rich(`c${at}`)], language: "go" })
        : block("divider", {}),
    );
    const h = createHarness({ settings: bigSettings, routes: [page(many)] });
    await h.command(PAGE);
    expect(h.panelNodes("code").length).toBeLessThanOrEqual(16);
    expect(h.panel()).toContain("Part 1 of ");
  });
});

describe("databases", () => {
  it("queries with a property=value filter and shows a table and a button per row", async () => {
    const h = createHarness();
    await h.command(`db ${DB} Status=Done`);
    expect(h.sent.at(-1)?.body["filter"]).toEqual({
      property: "Status",
      status: { equals: "Done" },
    });
    expect(h.panel()).toContain("Filter: Status = Done");
    expect(h.panelNodes("table")[0]?.columns?.map((column) => column.label)).toEqual([
      "Name",
      "Status",
      "Tags",
      "Points",
      "Done",
      "Due",
      "Notes",
      "Owner",
    ]);
    expect(h.panelNodes("input").map((node) => [node.nodeId, node.value])).toEqual([
      ["db-prop", "Status"],
      ["db-value", "Done"],
    ]);
    expect(h.panelIds()).toContain("row:0");
  });

  it("narrows by the typed property and value, text properties by contains", async () => {
    const h = createHarness();
    await h.command(`db ${DB}`);
    expect(h.panel()).toContain("No filter");
    await h.press("db-apply");
    expect(h.panel()).toContain("Type the property to filter by.");
    await h.type("db-prop", "Name");
    await h.type("db-value", "head");
    await h.press("db-apply");
    expect(h.sent.at(-1)?.body["filter"]).toEqual({
      property: "Name",
      title: { contains: "head" },
    });
    expect(h.panel()).toContain("Filter: Name contains head");
    expect(h.panelNodes("input")[1]?.value).toBe("head");
    await h.press("db-clear");
    expect(h.sent.at(-1)?.body).not.toHaveProperty("filter");
    expect(h.panel()).toContain("No filter");
  });
});

const open = async (h: H) => {
  await h.command(PAGE);
  await h.press("append");
};

describe("drafting from the panel", () => {
  it("appends: type, preview, Post sends the previewed blocks and refreshes the page", async () => {
    const h = createHarness();
    await open(h);
    expect(h.panel()).toContain("Append to Roadmap");
    await h.type("c-body", "## Added\n\n- item");
    await h.press("stage");
    expect(h.panel()).toContain("Approve: Append to page");
    expect(h.writes()).toEqual([]);
    await h.press("approve-w1");
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0]).toMatchObject({
      path: `/v1/blocks/${PAGE}/children`,
      body: { children: [{ type: "heading_2" }, { type: "bulleted_list_item" }] },
    });
    expect(h.panel()).toContain("Done: Append to page");
    expect(h.panelIds()).not.toContain("c-body");
    expect(h.panel()).toContain("[info:Page]");
  });

  it("clears the last outcome as soon as the next button is pressed", async () => {
    const h = createHarness();
    await open(h);
    await h.type("c-body", "## Added");
    await h.press("stage");
    await h.press("approve-w1");
    expect(h.panel()).toContain("Done: Append to page");
    await h.press("create-here");
    expect(h.panel()).not.toContain("Done: Append to page");
  });

  it("keeps the draft when the preview is discarded", async () => {
    const h = createHarness();
    await open(h);
    await h.type("c-body", "keep me");
    await h.press("stage");
    // The form leaves while its card waits, so the card is not pushed off a scrolled dock.
    expect(h.panelIds()).toContain("approve-w1");
    expect(h.panelIds()).not.toContain("c-body");
    expect(h.panel()).toContain("Your draft is kept");
    await h.press("discard-w1");
    expect(h.writes()).toEqual([]);
    expect(h.panelNodes("input").find((node) => node.nodeId === "c-body")?.value).toBe("keep me");
  });

  it("creates a page under the open page, title and all", async () => {
    const h = createHarness();
    await h.command(PAGE);
    await h.press("create-here");
    expect(h.panel()).toContain("New page under Roadmap");
    await h.type("c-title", "Child");
    await h.type("c-body", "text");
    await h.press("stage");
    await h.press("approve-w1");
    expect(h.writes()[0]).toMatchObject({
      path: "/v1/pages",
      body: {
        parent: { page_id: PAGE },
        properties: { title: { title: [{ text: { content: "Child" } }] } },
      },
    });
  });

  it("takes the selection or clipboard text (the client runs /notion with it) as the draft's content", async () => {
    const h = createHarness();
    await open(h);
    expect(h.panelIds()).toEqual(
      expect.arrayContaining(["client:selection:notion", "client:clipboard:notion"]),
    );
    await h.command("first selected text");
    await h.command("second one");
    expect(h.panelNodes("input").find((node) => node.nodeId === "c-body")?.value).toBe(
      "first selected text\n\nsecond one",
    );
    expect(h.sent.filter((entry) => entry.path === "/v1/search")).toHaveLength(0);
    // A bare /notion in a draft changes nothing; /notion cancel leaves it.
    await h.command();
    expect(h.panelNodes("input").find((node) => node.nodeId === "c-body")?.value).toBe(
      "first selected text\n\nsecond one",
    );
    await h.command("cancel");
    expect(h.panelIds()).not.toContain("c-body");
  });

  it("refuses a draft over the panel's size, pointing at the tools", async () => {
    const h = createHarness();
    await open(h);
    await h.type("c-body", "small");
    await h.type("c-body", "x".repeat(8001));
    expect(h.panel()).toContain("That text is too long.");
    expect(h.panelNodes("input").find((node) => node.nodeId === "c-body")?.value).toBe("small");
    await h.command("y".repeat(8000));
    expect(h.panel()).toContain("notion_append or notion_create");
    const [draft] = h.panelNodes("input").filter((node) => node.nodeId === "c-body");
    expect(Buffer.byteLength(draft?.value ?? "")).toBeLessThanOrEqual(8000);
  });

  it("starts a page with /notion new when a parent is set, and says what to do when none is", async () => {
    const without = createHarness();
    await without.command("new Ideas");
    expect(without.panel()).toContain("set the package setting “parent”");
    const h = createHarness({ settings: { ...SETTINGS, parent: PAGE } });
    await h.command();
    expect(h.panelIds()).toContain("new");
    await h.command("new Ideas");
    expect(h.panelNodes("input").find((node) => node.nodeId === "c-title")?.value).toBe("Ideas");
    await h.command("body from selection");
    await h.press("stage");
    await h.press("approve-w1");
    expect(h.writes()[0]?.body).toMatchObject({
      parent: { page_id: PAGE },
      properties: { title: { title: [{ text: { content: "Ideas" } }] } },
    });
  });

  it("refuses a press the panel no longer offers", async () => {
    const h = createHarness();
    await h.press("open:9");
    expect(h.panel()).toContain("That action is no longer available.");
    await h.press("stage");
    expect(h.panel()).toContain("Nothing to preview.");
    await h.press("approve-w7");
    expect(h.panel()).toContain("Nothing to approve.");
    await h.press("client:insert:x");
    expect(h.panel()).toContain("Buttons that fill the message");
  });
});

describe("a read tool", () => {
  it("opens what it read in the panel", async () => {
    const h = createHarness();
    await h.invoke("notion_read", { id: PAGE });
    expect(h.panel()).toContain("[info:Page]");
    expect(h.panel()).toContain("# Roadmap");
  });
});
