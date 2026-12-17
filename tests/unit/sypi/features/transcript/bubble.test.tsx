import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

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

  it("keeps the same margin at the window's right edge as at its left, and the margin is a setting", async () => {
    const m = await mountFeature(transcriptFeature, ["transcript"], { columns: 60 });
    mounted = m;
    m.client.switchSession("s1");
    m.emit(
      { sessionId: "s1", seq: 1, type: "message.started", messageId: "u", role: "user" },
      { sessionId: "s1", seq: 2, type: "block.delta", messageId: "u", blockId: "u-b", text: "hi" },
      { sessionId: "s1", seq: 3, type: "message.started", messageId: "a", role: "assistant" },
      { sessionId: "s1", seq: 4, type: "block.delta", messageId: "a", blockId: "a-b", text: "yo" },
    );
    await m.settle();
    /** Cells between the window's edge and the text of the assistant (left) and of the user (right). */
    const margins = () => {
      const rows = m.view.frame().split("\n");
      const user = rows.find((line) => line.includes("hi")) ?? "";
      const assistant = rows.find((line) => line.includes("yo")) ?? "";
      return { left: assistant.search(/\S/u), right: 60 - user.trimEnd().length };
    };
    const before = margins();
    expect(before.left).toBeGreaterThan(0);
    // The user's bubble pads its words by two cells; the assistant text stands at the margin itself.
    expect(before.right).toBe(before.left + 2);
    m.config.set(configWith({ transcript: { gutter: "0" } }));
    await m.settle();
    expect(margins()).toEqual({ left: before.left - 2, right: before.right - 2 });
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
    // The action bar's reserved row is empty room too, so it counts toward the spacing.
    expect(rowOf("line1") - rowOf("line0")).toBe(tight + 1);
  });

  it("centres the conversation in a column of the width the setting names", async () => {
    const m = await mountFeature(transcriptFeature, ["transcript"], { columns: 100 });
    mounted = m;
    m.client.switchSession("s1");
    m.emit(...say(0));
    await m.settle();
    /** Cells between the window's edge and the user's bubble text, at the right. */
    const right = (): number => {
      const row =
        m.view
          .frame()
          .split("\n")
          .find((line) => line.includes("line0")) ?? "";
      return 100 - row.trimEnd().length;
    };
    const wide = right();
    m.config.set(configWith({ transcript: { columnWidth: "60" } }));
    await m.settle();
    expect(right()).toBe(wide + 20);
  });

  it("renders assistant prose unboxed on canvas while user messages sit in a tinted bubble", async () => {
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
        text: "user-prompt",
      },
      { sessionId: "s1", seq: 3, type: "message.started", messageId: "a", role: "assistant" },
      {
        sessionId: "s1",
        seq: 4,
        type: "block.delta",
        messageId: "a",
        blockId: "a-b",
        text: "assistant-reply",
      },
    );
    await m.settle();
    const lines = m.view.frame().split("\n");
    const userRow = lines.find((line) => line.includes("user-prompt")) ?? "";
    const assistantRow = lines.find((line) => line.includes("assistant-reply")) ?? "";
    const headRow = lines.find((line) => line.includes("\u25c7")) ?? "";
    // User bubble is right-aligned with inner padding; assistant prose starts at the gutter below the head; the mark is centred in a two-cell box.
    expect(userRow.indexOf("user-prompt")).toBeGreaterThan(30);
    expect(assistantRow.indexOf("assistant-reply")).toBe(headRow.search(/\S/u) - 1);
  });
});
