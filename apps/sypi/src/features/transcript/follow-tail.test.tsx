import { afterEach, describe, expect, it } from "vitest";
import type { TodoPhase } from "../../state/entities.ts";
import { mountFeature } from "../testing.tsx";
import { todos } from "../todos/index.tsx";
import { transcriptFeature } from "./index.ts";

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
  const t = await mountFeature(transcriptFeature, ["transcript", "todos"]);
  todos.install({ ...t, slots: t.slots });
  t.client.switchSession("s1");
  for (let i = 0; i < messages; i++) t.emit(...say(i, "user"));
  await t.settle();
  mounted = t;
  return t;
}

const shrink = (t: Awaited<ReturnType<typeof mount>>, items: number) =>
  t.emit({ type: "todo.updated", sessionId: "s1", seq: ++seq, phases: plan(items) });

describe("follow tail", () => {
  it("keeps the newest message visible when a sibling takes rows and gives them back", async () => {
    const t = await mount(40);
    shrink(t, 16);
    await t.settle();
    expect(t.view.frame()).toContain("last line 39");
    shrink(t, 0);
    await t.settle();
    expect(t.view.frame()).toContain("last line 39");
    expect(t.view.frame()).not.toContain("Jump to live");
  });

  it("follows messages that arrive after the viewport shrank", async () => {
    const t = await mount(2);
    shrink(t, 16);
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
    shrink(t, 16);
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
});
