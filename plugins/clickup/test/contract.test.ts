import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { COMMENTS, SPRINT, TASK } from "./fixtures.ts";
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
    const many = Array.from({ length: 100 }, (_, at) => ({ ...TASK, id: `a${at}`, name: long }));
    const h = createHarness({
      settings: SETTINGS,
      routes: {
        "GET /team/9001/task": { body: { tasks: many, last_page: false } },
        [`GET /list/${SPRINT.id}/task`]: { body: { tasks: many, last_page: false } },
        [`GET /task/${ID}`]: {
          body: {
            ...TASK,
            name: long,
            text_content: long.repeat(5),
            subtasks: many,
            checklists: [
              { name: long, items: many.map((one) => ({ name: one.name, resolved: false })) },
            ],
          },
        },
        [`GET /task/${ID}/comment`]: {
          body: {
            comments: Array.from({ length: 20 }, (_, at) => ({
              ...COMMENTS[0],
              id: `${at}`,
              comment_text: long,
            })),
          },
        },
      },
    });
    const schema = tool("clickup_read").outputSchema;
    for (const input of [
      { kind: "teams" },
      { kind: "spaces" },
      { kind: "lists", id: "4001" },
      { kind: "my_tasks" },
      { kind: "tasks", id: SPRINT.id, page: 3 },
      { kind: "task", id: ID },
    ])
      expect(misfits(schema, await h.invoke("clickup_read", input)), JSON.stringify(input)).toEqual(
        [],
      );
  });

  it("every write outcome fits, whatever happened to the change", async () => {
    const h = createHarness({ settings: SETTINGS });
    const schema = tool("clickup_update").outputSchema;
    const input = { action: "comment", id: ID, text: "x".repeat(7000) };
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("clickup_update", input);
      let id: string | undefined;
      for (let tries = 0; tries < 100 && id === undefined; tries++) {
        id = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (id === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await h.press(id ?? "");
      expect(misfits(schema, await call)).toEqual([]);
    }
    expect(misfits(schema, await h.invoke("clickup_update", input, 3010))).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("clickup_read").inputSchema;
    expect(misfits(read, { kind: "my_tasks" })).toEqual([]);
    expect(misfits(read, { kind: "tasks", id: SPRINT.id, page: 10000 })).toEqual([]);
    expect(misfits(read, { kind: "task", id: "86a1b2c3d" })).toEqual([]);
    expect(misfits(read, {})).toHaveLength(1);
    expect(misfits(read, { kind: "projects" })).toHaveLength(1);
    expect(misfits(read, { kind: "task", id: "a b" })).toHaveLength(1);
    expect(misfits(read, { kind: "my_tasks", page: -1 })).toHaveLength(1);
    expect(misfits(read, { kind: "my_tasks", limit: 5 })).toHaveLength(1);
    const update = tool("clickup_update").inputSchema;
    expect(misfits(update, { action: "comment", id: ID, text: "x".repeat(8000) })).toEqual([]);
    expect(misfits(update, { action: "status", id: ID, status: "in review" })).toEqual([]);
    expect(misfits(update, { action: "due", id: ID, due_on: "none" })).toEqual([]);
    expect(
      misfits(update, {
        action: "create",
        list_id: SPRINT.id,
        name: "x",
        description: "y",
        due_on: "2025-12-04",
      }),
    ).toEqual([]);
    expect(misfits(update, { action: "comment", id: ID, text: "x".repeat(8001) })).toHaveLength(1);
    expect(misfits(update, { action: "create", name: "x".repeat(501) })).toHaveLength(1);
    expect(misfits(update, { action: "due", id: ID, due_on: "12/4" })).toHaveLength(1);
    expect(misfits(update, { action: "delete", id: ID })).toHaveLength(1);
    expect(misfits(update, { id: ID })).toHaveLength(1);
    expect(misfits(update, { action: "status", id: ID, extra: 1 })).toHaveLength(1);
  });
});
