import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "./index.ts";

const say = (n: number) =>
  [
    {
      sessionId: "s1",
      seq: 2 * n + 1,
      type: "message.started",
      messageId: `m${n}`,
      role: "user",
    },
    {
      sessionId: "s1",
      seq: 2 * n + 2,
      type: "block.delta",
      messageId: `m${n}`,
      blockId: `b${n}`,
      text: `line${n}`,
    },
  ] as const;

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

/** Rows from the bubble's top edge to the line holding `text`. */
const rowsAbove = (frame: string, text: string): number => {
  const lines = frame.split("\n");
  const at = lines.findIndex((line) => line.includes(text));
  const top = lines.findIndex((line) => /[╭┌]/u.test(line));
  return at - top;
};

describe("the chat bubble", () => {
  it("is drawn as a bordered box and its vertical padding follows the setting", async () => {
    const m = await mountFeature(transcriptFeature, ["transcript"], { columns: 60 });
    mounted = m;
    m.client.switchSession("s1");
    m.emit(
      { sessionId: "s1", seq: 1, type: "message.started", messageId: "u", role: "user" },
      {
        sessionId: "s1",
        seq: 2,
        type: "block.delta",
        messageId: "u",
        blockId: "u-b",
        text: "hello",
      },
    );
    await m.settle();
    const snug = rowsAbove(m.view.frame(), "hello");
    m.config.set(configWith({ transcript: { bubblePaddingY: 3 } }));
    await m.settle();
    expect(rowsAbove(m.view.frame(), "hello")).toBeGreaterThan(snug);
  });

  it("leaves as many empty rows between messages as the spacing setting says", async () => {
    const m = await mountFeature(transcriptFeature, ["transcript"], {
      columns: 60,
      settings: { transcript: { style: "compact", spacing: 0 } },
    });
    mounted = m;
    m.client.switchSession("s1");
    m.emit(...say(0), ...say(1));
    await m.settle();
    const rowOf = (text: string): number =>
      m.view
        .frame()
        .split("\n")
        .findIndex((line) => line.includes(text));
    const tight = rowOf("line1") - rowOf("line0");
    m.config.set(configWith({ transcript: { style: "compact", spacing: 2 } }));
    await m.settle();
    expect(rowOf("line1") - rowOf("line0")).toBe(tight + 2);
  });
});
