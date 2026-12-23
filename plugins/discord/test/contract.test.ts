import { describe, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { GENERAL, PARENT } from "./fixtures.ts";
import { createHarness, SETTINGS } from "./harness.ts";
import { misfits } from "./schema.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const tool = (id: string) => {
  const found = manifest.tools.find((entry) => entry.contributionId === id);
  if (!found) throw new Error(`no tool ${id}`);
  return found as unknown as { inputSchema: never; outputSchema: never };
};
const start = (routes: Record<string, never> = {}) => createHarness({ settings: SETTINGS, routes });

describe("the host checks a tool's input and output against the manifest's schemas", () => {
  it("every read result fits the output schema, even when the texts are long", async () => {
    const long = "x".repeat(5000);
    const h = start({
      [`GET /channels/${GENERAL.id}/messages`]: {
        body: Array.from({ length: 50 }, (_, at) => ({
          ...PARENT,
          id: `50000000000001${String(at).padStart(4, "0")}`,
          content: long,
        })),
      } as never,
    });
    const read = await h.invoke("discord_read_channel", { channel: "general", limit: 50 });
    expect(misfits(tool("discord_read_channel").outputSchema, read)).toEqual([]);
    expect((read as { rows: unknown[] }).rows).toHaveLength(50);
    const channels = await start().invoke("discord_read_channel", {});
    expect(misfits(tool("discord_read_channel").outputSchema, channels)).toEqual([]);
  });

  it("every write outcome fits, whatever happened to the message", async () => {
    const h = start();
    for (const press of ["discard", "approve"]) {
      const call = h.invoke("discord_post", { channel: "general", text: "hi", code: "x = 1" });
      const id = await eventually(() => {
        const found = h.panelIds().find((entry) => entry.startsWith(`${press}-`));
        if (found === undefined) throw new Error(`no ${press} button`);
        return found;
      });
      await h.press(id);
      expect(misfits(tool("discord_post").outputSchema, await call)).toEqual([]);
    }
    const expired = await h.invoke("discord_post", { channel: "general", text: "hi" }, 3010);
    expect(misfits(tool("discord_post").outputSchema, expired)).toEqual([]);
  });

  it("the inputs the tests send fit the input schemas, and the limits the schema names are the limits kept", () => {
    const read = tool("discord_read_channel").inputSchema;
    expect(misfits(read, {})).toEqual([]);
    expect(misfits(read, { channel: "general", limit: 50 })).toEqual([]);
    expect(misfits(read, { channel: "general", limit: 51 })).toHaveLength(1);
    const post = tool("discord_post").inputSchema;
    expect(
      misfits(post, { channel: GENERAL.id, text: "a", reply_to: PARENT.id, code: "b" }),
    ).toEqual([]);
    expect(misfits(post, { channel: "general", text: "x".repeat(2001) })).toHaveLength(1);
    expect(misfits(post, { channel: "general", text: "x", reply_to: "yesterday" })).toHaveLength(1);
    expect(misfits(post, { text: "no channel" })).toHaveLength(1);
    expect(misfits(post, { channel: "general", text: "x", extra: 1 })).toHaveLength(1);
  });
});
