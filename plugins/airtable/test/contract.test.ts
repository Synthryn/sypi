import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { ANA, BO } from "./fixtures.ts";
import { BASE, createHarness, ID, SETTINGS, TABLE } from "./harness.ts";
import { misfits } from "./schema.ts";

const tool = (id: string) => {
  const found = manifest.tools.find((entry) => entry.contributionId === id);
  if (!found) throw new Error(`no tool ${id}`);
  return found as unknown as { inputSchema: never; outputSchema: never };
};

describe("the host checks a tool's input and output against the manifest's schemas", () => {
  it("every read result fits the output schema, even with the longest texts and the most rows", async () => {
    const long = "x".repeat(5000);
    const many = Array.from({ length: 25 }, (_, at) => ({
      ...ANA,
      id: `recLong${String(at).padStart(9, "0")}`,
      fields: { ...ANA.fields, Name: long, Notes: long },
    }));
    const h = createHarness({
      settings: SETTINGS,
      routes: {
        "GET /meta/bases": {
          body: {
            bases: many.map((one) => ({ id: one.id, name: long, permissionLevel: long })),
            offset: "o".repeat(1024),
          },
        },
        [`GET /${BASE}/${TABLE}`]: {
          body: { records: many, offset: "o".repeat(1024) },
        },
        [`GET /${BASE}/${TABLE}/${ID}`]: {
          body: {
            ...ANA,
            fields: Object.fromEntries(Array.from({ length: 40 }, (_, at) => [`F${at}`, long])),
          },
        },
      },
    });
    const schema = tool("airtable_read").outputSchema;
    for (const input of [
      { kind: "bases", limit: 25 },
      { kind: "tables", base: BASE },
      { kind: "records", base: BASE, table: TABLE, limit: 25 },
      {
        kind: "records",
        base: BASE,
        table: TABLE,
        fields: ["Name", "Email", "Company", "Status", "Score", "Active", "Tags", "Notes", "Name"],
      },
      { kind: "record", base: BASE, table: TABLE, id: ID },
    ])
      expect(
        misfits(schema, await h.invoke("airtable_read", input)),
        JSON.stringify(input),
      ).toEqual([]);
  });

  it("every write outcome fits, whatever happened to the change", async () => {
    const h = createHarness({ settings: SETTINGS });
    const schema = tool("airtable_update").outputSchema;
    const input = {
      action: "update",
      base: BASE,
      table: TABLE,
      id: BO.id,
      fields: [{ name: "Notes", value: "x".repeat(7000) }],
    };
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("airtable_update", input);
      let id: string | undefined;
      for (let tries = 0; tries < 100 && id === undefined; tries++) {
        id = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (id === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await h.press(id ?? "");
      expect(misfits(schema, await call)).toEqual([]);
    }
    expect(misfits(schema, await h.invoke("airtable_update", input, 3010))).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("airtable_read").inputSchema;
    expect(misfits(read, { kind: "bases" })).toEqual([]);
    expect(
      misfits(read, {
        kind: "records",
        base: BASE,
        table: TABLE,
        search: "ana",
        formula: "{Score}>1",
        fields: ["Name"],
        limit: 25,
        offset: "itrAb12/recAna00000000A1",
      }),
    ).toEqual([]);
    expect(misfits(read, {})).toHaveLength(1);
    expect(misfits(read, { kind: "sheets" })).toHaveLength(1);
    expect(misfits(read, { kind: "tables", base: "tbl123456789012" })).toHaveLength(1);
    expect(misfits(read, { kind: "records", limit: 26 })).toHaveLength(1);
    expect(misfits(read, { kind: "bases", offset: "a b" })).toHaveLength(1);
    expect(misfits(read, { kind: "records", fields: Array(11).fill("x") })).toHaveLength(1);
    const update = tool("airtable_update").inputSchema;
    const at = { base: BASE, table: TABLE };
    expect(
      misfits(update, {
        action: "create",
        ...at,
        fields: [{ name: "Name", value: "x".repeat(8000) }],
      }),
    ).toEqual([]);
    expect(misfits(update, { action: "delete", ...at, id: ID })).toEqual([]);
    expect(
      misfits(update, {
        action: "update",
        ...at,
        id: ID,
        fields: [{ name: "Name", value: "x".repeat(8001) }],
      }),
    ).toHaveLength(1);
    expect(misfits(update, { action: "update", ...at, fields: [{ name: "Name" }] })).toHaveLength(
      1,
    );
    expect(misfits(update, { action: "drop", ...at })).toHaveLength(1);
    expect(misfits(update, { action: "delete", base: BASE })).toHaveLength(1);
    expect(misfits(update, { action: "delete", ...at, id: "abc" })).toHaveLength(1);
    expect(misfits(update, { action: "delete", ...at, id: ID, extra: 1 })).toHaveLength(1);
  });
});
