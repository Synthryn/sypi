import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { BASE, createHarness, ID, TABLE, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}) => createHarness({ routes });
interface Out {
  type: string;
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  next_offset: string;
  notes: string[];
}
const read = async (h: ReturnType<typeof start>, input: unknown) =>
  (await h.invoke("airtable_read", input)) as unknown as Out;
const RECORDS = `GET /${BASE}/${TABLE}`;

describe("airtable_read", () => {
  it("lists the bases the token reaches", async () => {
    const h = start();
    const out = await read(h, { kind: "bases" });
    expect(out.type).toBe("airtable.bases");
    expect(out.columns).toEqual(["Id", "Name", "Access"]);
    expect(out.rows).toEqual([
      [f.ACME.id, "Acme CRM", "create"],
      [f.SIDE.id, "Side project", "read"],
    ]);
    expect(h.calls("GET /meta/bases")[0]?.headers["Accept"]).toBe("application/json");
    expect(h.panel()).toContain("Side project");
  });

  it("lists a base's tables with their fields and types, the primary field named", async () => {
    const h = start();
    const out = await read(h, { kind: "tables", base: BASE });
    expect(out.summary).toBe(`2 tables in ${BASE}`);
    expect(out.rows[0]?.slice(0, 3)).toEqual([TABLE, "Contacts", "Name"]);
    expect(out.rows[0]?.[3]).toMatch(/^Name \(singleLineText\), Email \(email\), Company/u);
    expect(out.rows[1]?.[2]).toBe("Deal");
  });

  it("lists a table's records with the id column and the first six fields, the primary first", async () => {
    const h = start();
    const out = await read(h, { kind: "records", base: BASE, table: TABLE });
    expect(out.type).toBe("airtable.records");
    expect(out.summary).toBe("3 records in Contacts");
    expect(out.columns).toEqual(["Id", "Name", "Email", "Company", "Status", "Score", "Active"]);
    expect(out.rows[0]).toEqual([
      ID,
      "Ana Lindqvist",
      "ana@acme.test",
      "Northwind",
      "Customer",
      "82",
      "✓",
    ]);
    expect(out.rows[2]).toEqual([f.CY.id, "Cy Okafor", "–", "–", "–", "–", "–"]);
    const asked = h.calls(RECORDS)[0]?.query;
    expect(asked?.get("pageSize")).toBe("10");
    expect(asked?.getAll("fields[]")).toEqual([
      "Name",
      "Email",
      "Company",
      "Status",
      "Score",
      "Active",
    ]);
  });

  it("names its own fields and limit, and refuses a field the table does not have", async () => {
    const h = start();
    await read(h, {
      kind: "records",
      base: BASE,
      table: TABLE,
      fields: ["Score", "Name"],
      limit: 3,
    });
    expect(h.calls(RECORDS)[0]?.query.getAll("fields[]")).toEqual(["Score", "Name"]);
    expect(h.calls(RECORDS)[0]?.query.get("pageSize")).toBe("3");
    await expect(
      read(h, { kind: "records", base: BASE, table: TABLE, fields: ["Nope"] }),
    ).rejects.toThrow(/no field “Nope”/u);
  });

  it("searches with a formula built over the fields, or takes the model's own formula", async () => {
    const h = start();
    await read(h, { kind: "records", base: BASE, table: TABLE, search: "ana" });
    expect(h.calls(RECORDS)[0]?.query.get("filterByFormula")).toContain(
      'FIND("ana",LOWER({Name}&""))',
    );
    await read(h, { kind: "records", base: BASE, table: TABLE, formula: "{Score}>50" });
    expect(h.calls(RECORDS)[1]?.query.get("filterByFormula")).toBe("{Score}>50");
    await expect(
      read(h, { kind: "records", base: BASE, table: TABLE, formula: "1", search: "a" }),
    ).rejects.toThrow(/not both/u);
  });

  it("pages with offset tokens: next_offset out, offset in", async () => {
    const h = start({
      [RECORDS]: ({ query }) => ({
        body: {
          records: [f.ANA],
          ...(query.get("offset") ? {} : { offset: "itrAb12.-_/recAna00000000A1" }),
        },
      }),
    });
    const first = await read(h, { kind: "records", base: BASE, table: TABLE, limit: 1 });
    expect(first.next_offset).toBe("itrAb12.-_/recAna00000000A1");
    expect(first.notes[0]).toMatch(/next_offset/u);
    const second = await read(h, {
      kind: "records",
      base: BASE,
      table: TABLE,
      limit: 1,
      offset: first.next_offset,
    });
    expect(second.next_offset).toBe("");
    expect(h.calls(RECORDS)[1]?.query.get("offset")).toBe("itrAb12.-_/recAna00000000A1");
  });

  it("refuses an offset that is not a token", async () => {
    const h = start();
    await expect(
      read(h, { kind: "records", base: BASE, table: TABLE, offset: "a b&c" }),
    ).rejects.toThrow(/offset/u);
    expect(h.calls(RECORDS)).toHaveLength(0);
  });

  it("reads one record: every field, the link, and the panel shows it", async () => {
    const h = start();
    const out = await read(h, { kind: "record", base: BASE, table: TABLE, id: ID });
    expect(out.type).toBe("airtable.record");
    expect(out.summary).toBe("Ana Lindqvist (9 fields)");
    expect(out.meta).toContainEqual({
      key: "Link",
      value: `https://airtable.com/${BASE}/${TABLE}/${ID}`,
    });
    expect(out.text).toContain("Name: Ana Lindqvist\nEmail: ana@acme.test");
    expect(out.text).toContain("Tags: vip, emea");
    expect(out.text).toContain("Active: ✓");
    expect(h.panelIds()).toContain("delete");
  });

  it("refuses missing or malformed ids and an unknown kind before any record request", async () => {
    const h = start();
    await expect(read(h, { kind: "tables" })).rejects.toThrow(/not a base id/u);
    await expect(read(h, { kind: "records", base: BASE })).rejects.toThrow(/not a table id/u);
    await expect(read(h, { kind: "record", base: BASE, table: TABLE, id: "x" })).rejects.toThrow(
      /not a record id/u,
    );
    await expect(read(h, { kind: "sheets" })).rejects.toThrow(/kind is one of/u);
    await expect(read(h, { kind: "bases", limit: 26 })).rejects.toThrow(/at most 25/u);
    expect(h.calls(RECORDS)).toHaveLength(0);
    expect(h.calls(`GET /${BASE}/${TABLE}/x`)).toHaveLength(0);
  });

  it("explains an Airtable error with its own message and a hint", async () => {
    const h = start({
      "GET /meta/bases": {
        status: 403,
        body: {
          error: { type: "INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND", message: "Invalid permissions" },
        },
      },
    });
    await expect(read(h, { kind: "bases" })).rejects.toThrow(
      /HTTP 403: INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND: Invalid permissions: The token may not do this: check its scopes/u,
    );
    const plain = start({ "GET /meta/bases": { status: 404, body: { error: "NOT_FOUND" } } });
    await expect(read(plain, { kind: "bases" })).rejects.toThrow(/HTTP 404: NOT_FOUND: Not found/u);
  });

  it("drops a record the host cut in half and says so", async () => {
    const full = JSON.stringify({ records: [f.ANA, f.BO] });
    const h = start({
      [RECORDS]: { body: full.slice(0, full.indexOf('"Bo Chen') + 5), truncated: true },
    });
    const out = await read(h, { kind: "records", base: BASE, table: TABLE });
    expect(out.rows).toHaveLength(1);
    expect(out.truncated).toBe(true);
    expect(out.notes.join(" ")).toMatch(/size cap/u);
  });
});
