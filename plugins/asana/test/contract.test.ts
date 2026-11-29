import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { STORIES, SUBTASKS, TASK } from "./fixtures.ts";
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
    const many = Array.from({ length: 25 }, (_, at) => ({ ...TASK, gid: `${at + 1}`, name: long }));
    const h = createHarness({
      settings: SETTINGS,
      routes: {
        "GET /tasks": {
          body: { data: many, next_page: { offset: "o".repeat(1024) } },
        },
        "GET /projects": { body: { data: many } },
        [`GET /tasks/${ID}`]: {
          body: { data: { ...TASK, name: long, notes: long.repeat(5), assignee: { name: long } } },
        },
        [`GET /tasks/${ID}/subtasks`]: {
          body: {
            data: Array.from({ length: 25 }, (_, at) => ({
              ...SUBTASKS[0],
              gid: `${at + 1}`,
              name: long,
            })),
          },
        },
        [`GET /tasks/${ID}/stories`]: {
          body: {
            data: Array.from({ length: 20 }, (_, at) => ({
              ...STORIES[1],
              gid: `${at + 1}`,
              text: long,
            })),
          },
        },
      },
    });
    const schema = tool("asana_read").outputSchema;
    for (const input of [
      { kind: "tasks", limit: 25 },
      { kind: "projects", limit: 25 },
      { kind: "project_tasks", id: "1300000000000001" },
      { kind: "task", id: ID },
    ])
      expect(misfits(schema, await h.invoke("asana_read", input)), JSON.stringify(input)).toEqual(
        [],
      );
  });

  it("every write outcome fits, whatever happened to the change", async () => {
    const h = createHarness({ settings: SETTINGS });
    const schema = tool("asana_update").outputSchema;
    const input = { action: "comment", id: ID, text: "x".repeat(7000) };
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("asana_update", input);
      let id: string | undefined;
      for (let tries = 0; tries < 100 && id === undefined; tries++) {
        id = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (id === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await h.press(id ?? "");
      expect(misfits(schema, await call)).toEqual([]);
    }
    expect(misfits(schema, await h.invoke("asana_update", input, 3010))).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("asana_read").inputSchema;
    expect(misfits(read, { kind: "tasks" })).toEqual([]);
    expect(misfits(read, { kind: "task", id: ID, limit: 25, offset: "eyJ0.a-b_c=" })).toEqual([]);
    expect(misfits(read, {})).toHaveLength(1);
    expect(misfits(read, { kind: "teams" })).toHaveLength(1);
    expect(misfits(read, { kind: "task", id: "abc" })).toHaveLength(1);
    expect(misfits(read, { kind: "tasks", limit: 26 })).toHaveLength(1);
    expect(misfits(read, { kind: "tasks", offset: "a b" })).toHaveLength(1);
    const update = tool("asana_update").inputSchema;
    expect(misfits(update, { action: "comment", id: ID, text: "x".repeat(8000) })).toEqual([]);
    expect(misfits(update, { action: "complete", id: ID })).toEqual([]);
    expect(
      misfits(update, {
        action: "create",
        name: "x",
        notes: "y",
        due_on: "2025-12-04",
        project: ID,
      }),
    ).toEqual([]);
    expect(misfits(update, { action: "comment", id: ID, text: "x".repeat(8001) })).toHaveLength(1);
    expect(misfits(update, { action: "create", name: "x".repeat(501) })).toHaveLength(1);
    expect(misfits(update, { action: "create", name: "x", due_on: "12/4" })).toHaveLength(1);
    expect(misfits(update, { action: "delete", id: ID })).toHaveLength(1);
    expect(misfits(update, { id: ID })).toHaveLength(1);
    expect(misfits(update, { action: "complete", id: ID, extra: 1 })).toHaveLength(1);
  });
});
