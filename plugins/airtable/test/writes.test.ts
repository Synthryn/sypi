import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { BASE, createHarness, ID, SETTINGS, TABLE, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const sentWrites = (h: Harness) => h.sent.filter((entry) => !entry.call.startsWith("GET"));
const ROOT = "https://api.airtable.test/v0";
const AT = `${ROOT}/${BASE}/${TABLE}`;
const fields = (...pairs: [string, string][]) => pairs.map(([name, value]) => ({ name, value }));

/** The id of the first panel node whose id starts with `prefix`, waiting for the panel to show it. */
async function waitFor(h: Harness, prefix: string): Promise<string> {
  for (let tries = 0; tries < 200; tries++) {
    const found = h.panelIds().find((id) => id.startsWith(prefix));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`no ${prefix} in ${h.panelIds().join(", ")}`);
}
interface Outcome {
  status: string;
  action: string;
  target: string;
  preview: string;
  note: string;
}
const update = (input: Record<string, unknown>) => ({ base: BASE, table: TABLE, ...input });

describe("airtable_update", () => {
  it("updates: a card with the exact body, nothing sent before Approve, then exactly that body", async () => {
    const h = start();
    const call = h.invoke(
      "airtable_update",
      update({ action: "update", id: ID, fields: fields(["Score", "90"], ["Active", "no"]) }),
    );
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Update Ana Lindqvist");
    expect(h.panel()).toContain(`PATCH ${AT}/${ID}`);
    // A number field gets a JSON number and a checkbox a boolean: the card shows what is sent.
    expect(h.panel()).toContain('{\n "fields": {\n "Score": 90,\n "Active": false\n }\n}');
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect((await call) as unknown as Outcome).toMatchObject({
      status: "posted",
      note: "updated Ana Lindqvist",
    });
    expect(h.calls(`PATCH /${BASE}/${TABLE}/${ID}`)).toHaveLength(1);
    const sent = h.calls(`PATCH /${BASE}/${TABLE}/${ID}`)[0];
    expect(sent?.body).toEqual({ fields: { Score: 90, Active: false } });
    expect(sent?.destination).toBe("airtable-patch");
    expect(sent?.headers["Content-Type"]).toBe("application/json");
    expect(h.panel()).toContain("Done: Update Ana Lindqvist");
  });

  it("creates a record: values converted by the field's type, the whole body on the card", async () => {
    const h = start();
    const call = h.invoke(
      "airtable_update",
      update({
        action: "create",
        fields: fields(
          ["name", "Dee Park"],
          ["Score", "1,250"],
          ["Active", "yes"],
          ["Tags", "vip, emea ,"],
          ["Notes", "line one\nline two"],
          ["Status", ""],
        ),
      }),
    );
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Create a record in Contacts");
    expect(h.panel()).toContain(`POST ${AT}`);
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toBe(
      "created a record in Contacts (recNew0000000001)",
    );
    expect(h.calls(`POST /${BASE}/${TABLE}`)[0]?.body).toEqual({
      fields: {
        Name: "Dee Park",
        Score: 1250,
        Active: true,
        Tags: ["vip", "emea"],
        Notes: "line one\nline two",
        Status: null,
      },
    });
    expect(h.calls(`POST /${BASE}/${TABLE}`)[0]?.destination).toBe("airtable-post");
  });

  it("refuses what the table cannot take before any card: unknown or computed fields, bad numbers", async () => {
    const h = start();
    const bad = (pairs: [string, string][], pattern: RegExp, action = "update") =>
      expect(
        h.invoke("airtable_update", update({ action, id: ID, fields: fields(...pairs) })),
      ).rejects.toThrow(pattern);
    await bad([["Nope", "x"]], /Contacts has no field “Nope”. Its fields: Name, Email/u);
    await bad([["Created", "2025-01-01"]], /Created \(createdTime\) cannot be changed here/u);
    await bad([["Score", "lots"]], /Score takes a number/u);
    await bad([["Active", "maybe"]], /checkbox/u);
    await bad(
      [
        ["Score", "1"],
        ["score", "2"],
      ],
      /given twice/u,
    );
    await bad([], /fields is required/u);
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("deletes: a card naming the record and the DELETE line, a warning, one request after Approve", async () => {
    const h = start();
    const call = h.invoke("airtable_update", update({ action: "delete", id: f.BO.id }));
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Delete Bo Chen");
    expect(h.panel()).toContain(`DELETE ${AT}/${f.BO.id}`);
    expect(h.panel()).toContain("(no request body)");
    expect(h.panel()).toContain("no undo here");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toBe("deleted Bo Chen");
    expect(h.calls(`DELETE /${BASE}/${TABLE}/${f.BO.id}`)).toHaveLength(1);
    expect(h.calls(`DELETE /${BASE}/${TABLE}/${f.BO.id}`)[0]?.destination).toBe("airtable-delete");
  });

  it("a discarded change sends nothing and tells the model", async () => {
    const h = start();
    const call = h.invoke("airtable_update", update({ action: "delete", id: f.BO.id }));
    await h.press(await waitFor(h, "discard-"));
    expect(((await call) as unknown as Outcome).status).toBe("discarded");
    expect(sentWrites(h)).toHaveLength(0);
    expect(h.panel()).toContain("Discarded: Delete Bo Chen");
  });

  it("expires when nobody answers, and sends nothing", async () => {
    const h = start();
    const out = (await h.invoke(
      "airtable_update",
      update({ action: "delete", id: f.BO.id }),
      3010,
    )) as unknown as Outcome;
    expect(out.status).toBe("expired");
    expect(sentWrites(h)).toHaveLength(0);
    expect(h.panel()).toContain("Expired: Delete Bo Chen");
  });

  it("refuses a proposal no destination covers, before a card shows", async () => {
    const h = start({}, { ...SETTINGS, destinations: SETTINGS.destinations.slice(0, 3) });
    await expect(
      h.invoke("airtable_update", update({ action: "delete", id: f.BO.id })),
    ).rejects.toThrow(/No DELETE destination covers/u);
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("reports a write the server may have applied as not confirmed", async () => {
    const h = start({
      [`PATCH /${BASE}/${TABLE}/${ID}`]: { status: 503, body: { error: "SERVICE_UNAVAILABLE" } },
    });
    const call = h.invoke(
      "airtable_update",
      update({ action: "update", id: ID, fields: fields(["Score", "1"]) }),
    );
    await h.press(await waitFor(h, "approve-"));
    const out = (await call) as unknown as Outcome;
    expect(out.status).toBe("failed");
    expect(out.note).toMatch(/Not confirmed: HTTP 503/u);
  });

  it("explains a refused value with Airtable's own words", async () => {
    const h = start({
      [`POST /${BASE}/${TABLE}`]: {
        status: 422,
        body: {
          error: {
            type: "INVALID_MULTIPLE_CHOICE_OPTIONS",
            message: 'Insufficient permissions to create new select option "Gold"',
          },
        },
      },
    });
    const call = h.invoke(
      "airtable_update",
      update({ action: "create", fields: fields(["Status", "Gold"]) }),
    );
    await h.press(await waitFor(h, "approve-"));
    expect(((await call) as unknown as Outcome).note).toMatch(
      /INVALID_MULTIPLE_CHOICE_OPTIONS: Insufficient permissions to create new select option "Gold"/u,
    );
  });

  it("asks Airtable to convert the values when the schema answer was cut, and says so on the card", async () => {
    const h = start({
      [`GET /meta/bases/${BASE}/tables`]: { body: '{"tables":[{"id":"tblC', truncated: true },
    });
    const call = h.invoke(
      "airtable_update",
      update({ action: "create", fields: fields(["Score", "7"]) }),
    );
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain('"typecast": true');
    await h.press(approve);
    await call;
    expect(h.calls(`POST /${BASE}/${TABLE}`)[0]?.body).toEqual({
      fields: { Score: "7" },
      typecast: true,
    });
  });
});

describe("changes typed or pressed in the panel", () => {
  it("a new record from the table's field: Field: value lines, a card, then the exact body", async () => {
    const h = start();
    await h.command(`${BASE} ${TABLE}`);
    await h.type("compose", "Name: Dee Park\nScore: 7\nNotes: first line\nsecond line");
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Create a record in Contacts");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(h.calls(`POST /${BASE}/${TABLE}`)[0]?.body).toEqual({
      fields: { Name: "Dee Park", Score: 7, Notes: "first line\nsecond line" },
    });
    // The list is read again after the change.
    expect(h.calls(`GET /${BASE}/${TABLE}`)).toHaveLength(2);
    expect(h.panel()).toContain("Done: Create a record in Contacts");
  });

  it("a change on an open record, and a refusal keeps the text for another try", async () => {
    const h = start();
    await h.command(`${BASE} ${TABLE} ${ID}`);
    await h.type("compose", "Nope: 1");
    expect(h.panel()).toContain("Contacts has no field “Nope”");
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
    await h.type("compose", "Score: 90");
    expect(h.panel()).toContain("Approve: Update Ana Lindqvist");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`PATCH /${BASE}/${TABLE}/${ID}`)[0]?.body).toEqual({ fields: { Score: 90 } });
    // The record is read again, so the panel shows what Airtable now holds.
    expect(h.calls(`GET /${BASE}/${TABLE}/${ID}`)).toHaveLength(3);
  });

  it("Delete is a card, not a delete; Approve removes the record and goes back to the list", async () => {
    const h = start();
    await h.command();
    await h.press("open:0");
    await h.press("open:0");
    await h.press("open:1");
    await h.press("delete");
    expect(h.panel()).toContain("Approve: Delete Bo Chen");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`DELETE /${BASE}/${TABLE}/${f.BO.id}`)).toHaveLength(1);
    // The record is gone: the table list it came from is shown, read afresh.
    expect(h.panelIds()).toContain("table");
    expect(h.panelIds()).not.toContain("delete");
    expect(h.panel()).toContain("Done: Delete Bo Chen");
    await h.press("back");
    expect(h.panel()).toContain("Contacts");
  });

  it("Discard on a panel card sends nothing", async () => {
    const h = start();
    await h.command(`${BASE} ${TABLE} ${f.BO.id}`);
    await h.press("delete");
    await h.press(await waitFor(h, "discard-"));
    expect(sentWrites(h)).toHaveLength(0);
    expect(h.panelIds()).toContain("delete");
  });

  it("the field is only for a table or a record", async () => {
    const h = start();
    await h.command();
    await h.type("compose", "Name: x");
    expect(h.panel()).toContain("Open a table or a record first.");
    await h.type("search", "x");
    expect(h.panel()).toContain("Open a table to search it.");
  });
});
