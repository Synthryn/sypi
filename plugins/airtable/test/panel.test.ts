import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { BASE, createHarness, SETTINGS, TABLE, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const status = async (h: Harness, text?: string) =>
  ((await h.command(text)) as unknown as { status: string }).status;
const node = (h: Harness, id: string) => h.nodes().find((entry) => entry.nodeId === id);
const RECORDS = `GET /${BASE}/${TABLE}`;
const TABLE_IDS = `${BASE} ${TABLE}`;

describe("/airtable", () => {
  it("tells how to connect while the package has no destinations", async () => {
    const h = start({}, { destinations: [] as never });
    expect(await status(h)).toMatch(/not connected/u);
  });

  it("lists the bases as phone-sized buttons with what the token may do", async () => {
    const h = start();
    expect(await status(h)).toBe("shown");
    expect(node(h, "open:0")).toMatchObject({ label: "Acme CRM", icon: "database" });
    expect(node(h, "row-0-tags")?.items).toEqual([{ label: "create", tone: "success" }]);
    expect(node(h, "row-1-tags")?.items).toEqual([{ label: "read", tone: "neutral" }]);
    expect(h.panelIds()).toEqual(expect.arrayContaining(["open:1", "refresh"]));
    expect(h.panelIds()).not.toContain("back");
  });

  it("draws the tags as text for a client without badges", async () => {
    const h = createHarness({ badges: false });
    await h.command();
    expect(h.nodes().some((entry) => entry.kind === "badges")).toBe(false);
    expect(h.panel()).toContain("create");
  });

  it("walks base, table, records table, a record and Back through each level", async () => {
    const h = start();
    await h.command();
    await h.press("open:0");
    expect(h.panel()).toContain("Acme CRM");
    expect(h.panel()).toContain("Contacts");
    expect(h.panel()).toContain("9 fields · Name");
    await h.press("open:0");
    const table = node(h, "table");
    // The primary field leads, then the table's own order, as many columns as the setting says.
    expect(table?.columns?.map((column) => column.label)).toEqual([
      "Name",
      "Email",
      "Company",
      "Status",
    ]);
    expect(table?.rows?.[0]).toEqual(["Ana Lindqvist", "ana@acme.test", "Northwind", "Customer"]);
    expect(table?.rows?.[2]).toEqual(["Cy Okafor", "", "", ""]);
    expect(node(h, "open:0")?.label).toBe("1. Ana Lindqvist");
    expect(h.panel()).toContain("Acme CRM › Contacts");
    await h.press("open:1");
    expect(h.panelIds()).toEqual(expect.arrayContaining(["back", "delete", "compose", "fields"]));
    expect(h.panel()).toContain("bo@acme.test");
    await h.press("back");
    expect(h.panelIds()).toContain("table");
    await h.press("back");
    expect(h.panel()).toContain("9 fields");
    await h.press("back");
    expect(h.panelIds()).toContain("row-0");
    expect(h.calls("GET /meta/bases")).toHaveLength(2);
  });

  it("asks only for the shown columns and a page the panel can hold", async () => {
    const h = start();
    await h.command(TABLE_IDS);
    const asked = h.calls(RECORDS)[0]?.query;
    expect(asked?.get("pageSize")).toBe("8");
    expect(asked?.getAll("fields[]")).toEqual(["Name", "Email", "Company", "Status"]);
    expect(asked?.get("filterByFormula")).toBeNull();
  });

  it("stacks into lines for a client that draws no table", async () => {
    const h = createHarness({ table: false });
    await h.command(TABLE_IDS);
    expect(h.nodes().some((entry) => entry.kind === "table")).toBe(false);
    expect(h.panel()).toContain("1. Ana Lindqvist · ana@acme.test · Northwind · Customer");
  });

  it("shows a record: its fields in the table's order, none that are empty, Open and Delete", async () => {
    const h = start();
    await h.command(`${TABLE_IDS} ${f.ANA.id}`);
    expect(h.panelIds()).toEqual(expect.arrayContaining(["back", "delete", "compose", "fields"]));
    expect(
      h
        .nodes()
        .some(
          (entry) =>
            entry.nodeId === `client:open:https://airtable.com/${BASE}/${TABLE}/${f.ANA.id}`,
        ),
    ).toBe(true);
    expect(node(h, "opened-facts")?.text).toBe(
      `Contacts  ·  created 2025-11-18 09:00  ·  ${f.ANA.id}`,
    );
    // Short values are a Field | Value table in the table's own order; a long or multi-line one has its own block.
    expect(node(h, "fields")?.rows).toEqual([
      ["Name", "Ana Lindqvist"],
      ["Email", "ana@acme.test"],
      ["Company", "Northwind"],
      ["Status", "Customer"],
      ["Score", "82"],
      ["Active", "✓"],
      ["Tags", "vip, emea"],
      ["Created", "2025-11-18T09:00:00.000Z"],
    ]);
    expect(node(h, "f-0")?.label).toBe("Notes");
    expect(node(h, "f-0-v")?.text).toBe("Prefers email.\nRenewal in March.");
    expect(h.calls(`GET /${BASE}/${TABLE}/${f.ANA.id}`)[0]?.query.getAll("fields[]")).toEqual([]);
    await h.command(`${TABLE_IDS} ${f.CY.id}`);
    expect(node(h, "fields")?.rows).toEqual([["Name", "Cy Okafor"]]);
    expect(h.panelIds()).not.toContain("f-0");
    const plain = createHarness({ table: false });
    await plain.command(`${TABLE_IDS} ${f.ANA.id}`);
    expect(plain.panel()).toContain("Name: Ana Lindqvist\nEmail: ana@acme.test");
  });

  it("searches the table with a formula over its fields, and clears it", async () => {
    const h = start();
    await h.command(TABLE_IDS);
    await h.type("search", 'Ana "L"');
    const asked = h.calls(RECORDS)[1]?.query;
    expect(asked?.get("filterByFormula")).toMatch(
      /^OR\(FIND\("ana \\"l\\"",LOWER\(\{Name\}&""\)\),FIND\(.*\{Email\}.*\{Notes\}/u,
    );
    expect(asked?.getAll("fields[]")).toEqual(["Name", "Email", "Company", "Status"]);
    expect(h.panel()).toContain('Search: “Ana "L"”');
    expect(h.panelIds()).toContain("clear");
    await h.press("clear");
    expect(h.calls(RECORDS)[2]?.query.get("filterByFormula")).toBeNull();
    expect(h.panelIds()).not.toContain("clear");
    await status(h, "search ana");
    expect(h.calls(RECORDS)[3]?.query.get("filterByFormula")).toContain('FIND("ana"');
  });

  it("says when nothing matches", async () => {
    const h = start({ [RECORDS]: { body: { records: [] } } });
    await h.command(TABLE_IDS);
    expect(h.panel()).toContain("This table has no records.");
    await h.type("search", "zzz");
    expect(h.panel()).toContain("No record matches.");
  });

  it("opens by row number and by ids", async () => {
    const h = start({ [`GET /${BASE}/${f.DEALS.id}`]: { body: { records: [] } } });
    await h.command();
    await status(h, "#1");
    expect(h.panel()).toContain("Contacts");
    await status(h, "#1");
    expect(h.panelIds()).toContain("table");
    await status(h, "#2");
    expect(h.panel()).toContain("bo@acme.test");
    expect(await status(h, "#9")).toMatch(/not in the list/u);
    expect(await status(h, `${BASE} ${f.DEALS.id}`)).toBe("shown");
    // The crumb names the base by its id when only ids were given.
    expect(h.panel()).toContain(`${BASE} › Deals`);
  });

  it("pages with Next and Prev using the offset tokens, and says which page", async () => {
    const h = start({
      [RECORDS]: ({ query }) => ({
        body: {
          records: [query.get("offset") === "itrPage2/recBo000000000B2" ? f.CY : f.ANA],
          ...(query.get("offset") === null ? { offset: "itrPage2/recBo000000000B2" } : {}),
        },
      }),
    });
    await h.command(TABLE_IDS);
    expect(node(h, "pages")?.label).toBe("Page 1");
    expect(h.panelIds()).toContain("next");
    expect(h.panelIds()).not.toContain("prev");
    await h.press("next");
    expect(h.calls(RECORDS)[1]?.query.get("offset")).toBe("itrPage2/recBo000000000B2");
    expect(h.panel()).toContain("Cy Okafor");
    expect(node(h, "pages")?.label).toBe("Page 2");
    expect(h.panelIds()).toContain("prev");
    expect(h.panelIds()).not.toContain("next");
    await h.press("prev");
    expect(h.calls(RECORDS)[2]?.query.get("offset")).toBeNull();
    expect(h.panel()).toContain("Ana Lindqvist");
  });

  it("says when the host cut the answer, and keeps only whole rows", async () => {
    const full = JSON.stringify({ records: [f.ANA, f.BO] });
    const h = start({
      [RECORDS]: { body: full.slice(0, full.indexOf('"Bo Chen') + 5), truncated: true },
    });
    await h.command(TABLE_IDS);
    expect(h.panel()).toContain("size cap");
    expect(h.panelIds()).toContain("open:0");
    expect(h.panelIds()).not.toContain("open:1");
  });

  it("reads a table whose fields are past a cut schema, columns from what came back", async () => {
    const full = JSON.stringify({ tables: f.TABLES });
    const h = start({
      [`GET /meta/bases/${BASE}/tables`]: { body: full.slice(0, 60), truncated: true },
    });
    await h.command(TABLE_IDS);
    expect(h.calls(RECORDS)[0]?.query.getAll("fields[]")).toEqual([]);
    expect(node(h, "table")?.columns?.map((column) => column.label)).toEqual([
      "Name",
      "Email",
      "Company",
      "Status",
    ]);
  });

  it("stays inside what the host takes however many records and long fields come back", async () => {
    const many = Array.from({ length: 100 }, (_, at) => ({
      ...f.ANA,
      id: `recMany${String(at).padStart(9, "0")}`,
      fields: { ...f.ANA.fields, Name: `${"long name ".repeat(40)}${at}` },
    }));
    const h = start({ [RECORDS]: { body: { records: many } } }, { ...SETTINGS, panelRows: 20 });
    await h.command(TABLE_IDS);
    expect(h.nodes().length).toBeLessThanOrEqual(128);
    const long = start({
      [`GET /${BASE}/${TABLE}/${f.ANA.id}`]: {
        body: {
          ...f.ANA,
          fields: Object.fromEntries(
            Array.from({ length: 60 }, (_, at) => [`Field ${at}`, "x".repeat(900)]),
          ),
        },
      },
    });
    await long.command(`${TABLE_IDS} ${f.ANA.id}`);
    expect(long.nodes().length).toBeLessThanOrEqual(128);
  });

  it("explains an Airtable error with its own message and a hint, in the panel", async () => {
    const h = start({
      "GET /meta/bases": {
        status: 401,
        body: { error: { type: "AUTHENTICATION_REQUIRED", message: "Authentication required" } },
      },
    });
    expect(await status(h)).toMatch(
      /HTTP 401: AUTHENTICATION_REQUIRED: Authentication required: Airtable refused the token/u,
    );
    expect(h.panel()).toContain("HTTP 401");
  });

  it("Refresh reads the shown view again", async () => {
    const h = start();
    await h.command(TABLE_IDS);
    await h.press("refresh");
    expect(h.calls(RECORDS)).toHaveLength(2);
  });
});
