import { afterEach, describe, expect, it } from "vitest";
import type { TodoPhase } from "../../../../../apps/sypi/src/state/entities.ts";
import { mountFeature } from "../testing.tsx";
import { todos } from "../../../../../apps/sypi/src/features/todos/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const plan = (items: number): TodoPhase[] => [
  {
    name: "Plan",
    items: Array.from({ length: items }, (_, i) => ({
      content: `step ${i}`,
      status: "pending" as const,
    })),
  },
];

let seq = 0;
/** One long line: a narrow terminal wraps it onto several rows. */
const WIDE = "word ".repeat(24);
const say = (i: number, role: "user" | "assistant", filler = "") =>
  [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: `m${i}`, role },
    {
      sessionId: "s1",
      seq: ++seq,
      type: "block.delta",
      messageId: `m${i}`,
      blockId: `b${i}`,
      text: `note ${i} ${filler}\n\nlast line ${i}`,
    },
  ] as const;

async function mount(messages: number) {
  const t = await mountFeature(transcriptFeature, ["transcript", "todos"], {
    settings: { progress: { smoothJump: false } },
  });
  todos.install({ ...t, slots: t.slots });
  t.client.switchSession("s1");
  for (let i = 0; i < messages; i++) t.emit(...say(i, "user"));
  await t.settle();
  mounted = t;
  return t;
}

/** The todo card above the transcript takes a row per item plus its header and edge rows; 14 leaves the transcript a few rows. */
const shrink = (t: Awaited<ReturnType<typeof mount>>, items: number) =>
  t.emit({ type: "todo.updated", sessionId: "s1", seq: ++seq, phases: plan(items) });

describe("follow tail", () => {
  it("keeps the newest message visible when a sibling takes rows and gives them back", async () => {
    const t = await mount(40);
    shrink(t, 14);
    await t.settle();
    expect(t.view.frame()).toContain("last line 39");
    shrink(t, 0);
    await t.settle();
    expect(t.view.frame()).toContain("last line 39");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("follows messages that arrive after the viewport shrank", async () => {
    const t = await mount(2);
    shrink(t, 14);
    await t.settle();
    t.emit(...say(2, "assistant"));
    await t.settle();
    t.emit(...say(3, "assistant"));
    await t.settle();
    expect(t.view.frame()).toContain("last line 3");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("follows when the viewport shrinks and a message arrives in the same pass", async () => {
    const t = await mount(2);
    shrink(t, 14);
    t.emit(...say(2, "assistant"));
    await t.settle();
    expect(t.view.frame()).toContain("last line 2");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("keeps following when the terminal narrows and the messages wrap taller", async () => {
    const t = await mountFeature(transcriptFeature, ["transcript"], { columns: 150 });
    mounted = t;
    t.client.switchSession("s1");
    for (let i = 0; i < 12; i++) t.emit(...say(i, "user", WIDE));
    await t.settle();
    await t.view.user.resize(40, 44);
    await t.settle();
    expect(t.view.frame()).toContain("last line 11");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("keeps following a streaming reply through a burst of resizes and back", async () => {
    const t = await mountFeature(transcriptFeature, ["transcript"], { columns: 150 });
    mounted = t;
    t.client.switchSession("s1");
    t.emit(...say(0, "user"));
    t.emit(...say(1, "assistant", WIDE));
    await t.settle();
    for (const columns of [120, 90, 60, 45, 40, 70, 110, 150]) {
      await t.view.user.resize(columns, 44);
      t.emit({
        sessionId: "s1",
        seq: ++seq,
        type: "block.delta",
        messageId: "m1",
        blockId: "b1",
        text: ` ${WIDE}`,
      });
    }
    await t.settle();
    t.emit(...say(2, "assistant"));
    await t.settle();
    expect(t.view.frame()).toContain("last line 2");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("follows again once the user sends a message after scrolling away", async () => {
    const t = await mount(40);
    await t.view.user.scroll(t.view.getByText("last line 39"), -60);
    await t.settle();
    await t.view.findByText(/Jump to live/u);
    t.emit(...say(40, "user"));
    await t.settle();
    expect(t.view.frame()).toContain("last line 40");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("follows again when the reply arrives in the same update as the request", async () => {
    const t = await mount(40);
    await t.view.user.scroll(t.view.getByText("last line 39"), -60);
    await t.settle();
    await t.view.findByText(/Jump to live/u);
    t.emit(...say(40, "user"), ...say(41, "assistant"));
    await t.settle();
    expect(t.view.frame()).toContain("last line 41");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("stays where the person reads when older history brings the first request", async () => {
    const t = await mount(0);
    for (let i = 0; i < 40; i++) t.emit(...say(i, "assistant"));
    await t.settle();
    await t.view.user.scroll(t.view.getByText("last line 39"), -60);
    await t.settle();
    await t.view.findByText(/Jump to live/u);
    t.client.setHistory("s1", [{ id: "user-old", role: "user", text: "an old request" }]);
    await t.settle();
    expect(t.view.frame()).toContain("Jump to live");
  });

  it("one press on Jump to live returns to a reply that is still streaming", async () => {
    const t = await mount(40);
    t.emit(...say(40, "assistant"));
    await t.settle();
    await t.view.user.scroll(t.view.getByText("last line 40"), -60);
    await t.settle();
    await t.view.findByText(/Jump to live/u);
    const grow = (i: number) =>
      t.emit({
        sessionId: "s1",
        seq: ++seq,
        type: "block.delta",
        messageId: "m40",
        blockId: "b40",
        text: `\n\nmore ${i}`,
      });
    grow(0);
    await t.settle();
    const press = t.view.user.press(t.view.getByText(/Jump to live/u));
    grow(1);
    await press;
    grow(2);
    await t.settle();
    expect(t.view.frame()).toContain("more 2");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("counts a message that arrives below while the feed is scrolled up, and clears on return", async () => {
    const t = await mount(40);
    await t.view.user.scroll(t.view.getByText("last line 39"), -60);
    await t.settle();
    await t.view.findByText(/Jump to live/u);
    expect(t.view.frame()).not.toMatch(/Jump to live\s+\d/u);
    t.emit(...say(40, "assistant"));
    await t.settle();
    expect(t.view.frame()).toMatch(/Jump to live\s+1/u);
    await t.actions.run("transcript.jumpTail");
    await t.settle();
    expect(t.view.frame()).not.toContain("Jump to live");
  });
});
