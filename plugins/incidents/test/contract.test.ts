import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { INCIDENT, NOTES, ONCALLS } from "./fixtures.ts";
import { createHarness, ID, SETTINGS } from "./harness.ts";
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
      ...INCIDENT,
      id: `Q${at}AAAAAA`,
      title: long,
    }));
    const h = createHarness({
      settings: SETTINGS,
      routes: {
        "GET /incidents": { body: { incidents: many, more: true } },
        [`GET /incidents/${ID}`]: {
          body: { incident: { ...INCIDENT, title: long, service: { summary: long } } },
        },
        [`GET /incidents/${ID}/notes`]: {
          body: {
            notes: Array.from({ length: 20 }, (_, at) => ({
              ...NOTES[0],
              id: `N${at}`,
              content: long,
            })),
          },
        },
        "GET /oncalls": {
          body: {
            oncalls: Array.from({ length: 25 }, () => ({
              ...ONCALLS[0],
              schedule: { summary: long },
            })),
            more: true,
          },
        },
      },
    });
    const schema = tool("incidents_read").outputSchema;
    for (const input of [
      { kind: "incidents", limit: 25 },
      { kind: "incidents", status: "resolved" },
      { kind: "incidents", id: ID },
      { kind: "oncall", limit: 25 },
    ])
      expect(
        misfits(schema, await h.invoke("incidents_read", input)),
        JSON.stringify(input),
      ).toEqual([]);
  });

  it("every write outcome fits, whatever happened to the change", async () => {
    const h = createHarness({ settings: SETTINGS });
    const schema = tool("incidents_update").outputSchema;
    const input = { id: ID, action: "note", note: "x".repeat(7000) };
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("incidents_update", input);
      let id: string | undefined;
      for (let tries = 0; tries < 100 && id === undefined; tries++) {
        id = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (id === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await h.press(id ?? "");
      expect(misfits(schema, await call)).toEqual([]);
    }
    expect(misfits(schema, await h.invoke("incidents_update", input, 3010))).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("incidents_read").inputSchema;
    expect(misfits(read, { kind: "incidents" })).toEqual([]);
    expect(misfits(read, { kind: "incidents", id: ID, status: "resolved", limit: 25 })).toEqual([]);
    expect(misfits(read, { kind: "oncall" })).toEqual([]);
    expect(misfits(read, {})).toHaveLength(1);
    expect(misfits(read, { kind: "teams" })).toHaveLength(1);
    expect(misfits(read, { kind: "incidents", id: "lower" })).toHaveLength(1);
    expect(misfits(read, { kind: "incidents", limit: 26 })).toHaveLength(1);
    expect(misfits(read, { kind: "incidents", status: "all" })).toHaveLength(1);
    const update = tool("incidents_update").inputSchema;
    expect(misfits(update, { id: ID, action: "note", note: "x".repeat(8000) })).toEqual([]);
    expect(misfits(update, { id: ID, action: "resolve" })).toEqual([]);
    expect(misfits(update, { id: ID, action: "note", note: "x".repeat(8001) })).toHaveLength(1);
    expect(misfits(update, { id: ID, action: "delete" })).toHaveLength(1);
    expect(misfits(update, { action: "resolve" })).toHaveLength(1);
    expect(misfits(update, { id: ID, action: "resolve", extra: 1 })).toHaveLength(1);
  });
});
