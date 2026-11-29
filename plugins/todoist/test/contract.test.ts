import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import * as f from "./fixtures.ts";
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
    const many = Array.from({ length: 60 }, (_, at) => ({
      ...f.TASK,
      id: `${at + 1}`,
      content: long,
    }));
    const h = createHarness({
      settings: SETTINGS,
      routes: {
        "GET /tasks": { body: many },
        "GET /projects": { body: many.map((one) => ({ ...f.WORK, id: one.id, name: long })) },
        "GET /labels": {
          body: [...many.map((one) => ({ ...f.URGENT, id: one.id, name: long })), f.URGENT],
        },
        [`GET /tasks/${ID}`]: { body: { ...f.TASK, content: long, description: long.repeat(5) } },
        "GET /comments": {
          body: Array.from({ length: 20 }, (_, at) => ({
            ...f.COMMENTS[0],
            id: `${at}`,
            content: long,
          })),
        },
      },
    });
    const schema = tool("todoist_read").outputSchema;
    for (const input of [
      { kind: "today", limit: 25 },
      { kind: "upcoming", limit: 25 },
      { kind: "projects", limit: 25 },
      { kind: "labels", limit: 25 },
      { kind: "label_tasks", label: "urgent" },
      { kind: "project_tasks", id: f.WORK.id },
      { kind: "task", id: ID },
    ]) {
      const out = await h.invoke("todoist_read", input);
      expect(misfits(schema, out), JSON.stringify(input)).toEqual([]);
    }
  });

  it("every write outcome fits, whatever happened to the change", async () => {
    const h = createHarness({ settings: SETTINGS });
    const schema = tool("todoist_update").outputSchema;
    const input = { action: "comment", id: ID, text: "x".repeat(7000) };
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("todoist_update", input);
      let id: string | undefined;
      for (let tries = 0; tries < 100 && id === undefined; tries++) {
        id = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (id === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await h.press(id ?? "");
      expect(misfits(schema, await call)).toEqual([]);
    }
    expect(misfits(schema, await h.invoke("todoist_update", input, 3010))).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("todoist_read").inputSchema;
    expect(misfits(read, { kind: "today" })).toEqual([]);
    expect(misfits(read, { kind: "task", id: ID, limit: 25, offset: "100" })).toEqual([]);
    expect(misfits(read, { kind: "label_tasks", label: "calls" })).toEqual([]);
    expect(misfits(read, {})).toHaveLength(1);
    expect(misfits(read, { kind: "teams" })).toHaveLength(1);
    expect(misfits(read, { kind: "task", id: "a b" })).toHaveLength(1);
    expect(misfits(read, { kind: "today", limit: 26 })).toHaveLength(1);
    expect(misfits(read, { kind: "today", offset: "a b" })).toHaveLength(1);
    const write = tool("todoist_update").inputSchema;
    expect(misfits(write, { action: "comment", id: ID, text: "x".repeat(8000) })).toEqual([]);
    expect(misfits(write, { action: "complete", id: ID })).toEqual([]);
    expect(
      misfits(write, {
        action: "create",
        content: "x",
        description: "y",
        due_string: "tomorrow 5pm",
        priority: "p1",
        labels: ["a"],
        project_id: ID,
      }),
    ).toEqual([]);
    expect(
      misfits(write, {
        action: "create_many",
        items: [{ content: "x", priority: "p3" }, { content: "y" }],
      }),
    ).toEqual([]);
    expect(misfits(write, { action: "comment", id: ID, text: "x".repeat(8001) })).toHaveLength(1);
    expect(misfits(write, { action: "create", content: "x".repeat(501) })).toHaveLength(1);
    expect(misfits(write, { action: "create", content: "x", priority: "p5" })).toHaveLength(1);
    expect(misfits(write, { action: "create_many", items: [{ priority: "p1" }] })).toHaveLength(1);
    expect(
      misfits(write, {
        action: "create_many",
        items: Array.from({ length: 26 }, () => ({ content: "x" })),
      }),
    ).toHaveLength(1);
    expect(misfits(write, { action: "delete", id: ID })).toHaveLength(1);
    expect(misfits(write, { id: ID })).toHaveLength(1);
    expect(misfits(write, { action: "complete", id: ID, extra: 1 })).toHaveLength(1);
  });
});
