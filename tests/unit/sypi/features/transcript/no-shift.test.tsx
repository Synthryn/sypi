import { afterEach, describe, expect, it } from "vitest";
import { messageActionsFeature } from "../../../../../apps/sypi/src/features/message-actions/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../testing.tsx";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const S = "s1";
let seq = 0;

async function mount(): Promise<Mounted> {
  const m = await mountFeature(transcriptFeature, ["transcript"], { columns: 80, rows: 30 });
  mounted = m;
  m.client.switchSession(S);
  m.emit(
    { sessionId: S, seq: ++seq, type: "message.started", messageId: "u", role: "user" },
    { sessionId: S, seq: ++seq, type: "block.delta", messageId: "u", blockId: "ub", text: "ask" },
    { sessionId: S, seq: ++seq, type: "run.started", runId: "r" },
    { sessionId: S, seq: ++seq, type: "message.started", messageId: "a", role: "assistant" },
  );
  return m;
}

const say = async (m: Mounted, text: string): Promise<void> => {
  m.emit({ sessionId: S, seq: ++seq, type: "block.delta", messageId: "a", blockId: "b", text });
  await m.settle();
};

const rowOf = (m: Mounted, text: string | RegExp): number =>
  m.view
    .frame()
    .split("\n")
    .findIndex((line) => (typeof text === "string" ? line.includes(text) : text.test(line)));

/** The row that holds the language name alone. */
const LABEL = /^\W*ts\s*$/u;

describe("nothing in the conversation moves once it is drawn", () => {
  it("names a code block's language while its fence is open, so closing it moves no line", async () => {
    const m = await mount();
    await say(m, "Change it:\n\n```ts\nconst first = 1;\n");
    const label = rowOf(m, LABEL);
    const code = rowOf(m, "const first");
    expect(label).toBeGreaterThan(-1);
    expect(code).toBeGreaterThan(label);
    await say(m, "```\n\nDone.");
    m.emit({ sessionId: S, seq: ++seq, type: "run.finished", runId: "r", status: "done" });
    await m.settle();
    expect(rowOf(m, LABEL)).toBe(label);
    expect(rowOf(m, "const first")).toBe(code);
  });

  it("keeps the action bar's row before the feature that draws the bar has loaded", async () => {
    const m = await mount();
    await say(m, "the reply");
    const before = rowOf(m, "the reply");
    expect(before).toBeGreaterThan(-1);
    messageActionsFeature.install(m);
    await m.settle();
    expect(rowOf(m, "the reply")).toBe(before);
  });
});
