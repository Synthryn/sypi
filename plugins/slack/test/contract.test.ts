import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { createHarness, SETTINGS, type Route } from "./harness.ts";
import { misfits } from "./schema.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const tool = (id: string) => {
  const found = manifest.tools.find((entry) => entry.contributionId === id);
  if (!found) throw new Error(`no tool ${id}`);
  return found as unknown as { inputSchema: never; outputSchema: never };
};
const start = (routes: Record<string, Route> = {}) => createHarness({ settings: SETTINGS, routes });

describe("the host checks a tool's input and output against the manifest's schemas", () => {
  it("every read result fits the output schema, even when the texts are long", async () => {
    const long = "x".repeat(5000);
    const h = start({
      "conversations.history": {
        body: {
          ok: true,
          messages: Array.from({ length: 60 }, (_, at) => ({
            user: "U01ANA0000",
            text: long,
            ts: `1763632200.${String(at).padStart(6, "0")}`,
          })),
        },
      },
    });
    const read = await h.invoke("slack_read_channel", { channel: "general", limit: 50 });
    expect(misfits(tool("slack_read_channel").outputSchema, read)).toEqual([]);
    expect((read as { rows: unknown[] }).rows).toHaveLength(50);
    const found = await start().invoke("slack_search", { query: "deploy" });
    expect(misfits(tool("slack_search").outputSchema, found)).toEqual([]);
    const thread = await start().invoke("slack_read_channel", {
      channel: "general",
      thread_ts: "1763632200.000100",
    });
    expect(misfits(tool("slack_read_channel").outputSchema, thread)).toEqual([]);
  });

  it("every write outcome fits, whatever happened to the message", async () => {
    const h = start();
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("slack_post", { channel: "general", text: "hi", code: "x = 1" });
      const id = await eventually(() => {
        const found = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (found === undefined) throw new Error(`no ${press} button`);
        return found;
      });
      await h.press(id);
      expect(misfits(tool("slack_post").outputSchema, await call)).toEqual([]);
    }
    const expired = await h.invoke("slack_post", { channel: "general", text: "hi" }, 3010);
    expect(misfits(tool("slack_post").outputSchema, expired)).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", async () => {
    const search = tool("slack_search").inputSchema;
    expect(misfits(search, { query: "in:#general deploy", limit: 20 })).toEqual([]);
    expect(misfits(search, { query: "x", limit: 21 })).toHaveLength(1);
    expect(misfits(search, { query: "" })).toHaveLength(1);
    const read = tool("slack_read_channel").inputSchema;
    expect(
      misfits(read, { channel: "general", limit: 50, thread_ts: "1763632200.000100" }),
    ).toEqual([]);
    expect(misfits(read, { channel: "general", thread_ts: "yesterday" })).toHaveLength(1);
    const post = tool("slack_post").inputSchema;
    expect(
      misfits(post, {
        channel: "C01GENERAL",
        text: "a",
        thread_ts: "1763632200.000100",
        code: "b",
      }),
    ).toEqual([]);
    expect(misfits(post, { channel: "general", text: "x".repeat(3001) })).toHaveLength(1);
    expect(misfits(post, { text: "no channel" })).toHaveLength(1);
    expect(misfits(post, { channel: "general", text: "x", extra: 1 })).toHaveLength(1);
  });
});
