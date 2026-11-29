import { afterEach, describe, expect, it } from "vitest";
import { createRuntimeAdapter, type RuntimeEntry } from "../../runtime/adapter.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "./index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const row = (id: string, fields: Partial<RuntimeEntry>): RuntimeEntry => ({
  id,
  kind: "assistant",
  status: "completed",
  content: "",
  ...fields,
});
const view = (transcript: readonly RuntimeEntry[]) =>
  ({
    profile: { id: "p", label: "Default" },
    projection: {
      identity: { sessionId: "s1" },
      submissions: [],
      waitingApprovals: [],
      recent: [],
    },
    transcript,
  }) as never;

const TURN = [
  row("u1", { kind: "user", content: "fix it" }),
  row("a1", { content: "Looking at the code" }),
  row("t1", { kind: "tool", tool: "bash", content: "ok", input: '{"command":"ls"}' }),
  row("a2", { content: "Now the tests" }),
  row("t2", { kind: "tool", tool: "bash", content: "ok", input: '{"command":"pwd"}' }),
  row("u2", { kind: "user", content: "thanks" }),
  row("a3", { content: "Welcome" }),
];

async function show(settings = {}) {
  const m = await mountFeature(transcriptFeature, ["transcript"], { settings, columns: 100 });
  mounted = m;
  m.client.switchSession("s1");
  createRuntimeAdapter(m.client).ingest(view(TURN));
  m.client.flush();
  await m.settle();
  return m;
}

/** The assistant's mark stands at the first row of each bubble that starts a turn. */
const labels = (frame: string) =>
  frame.split("\n").filter((line) => line.includes("\u25c7")).length;

describe("a turn's messages", () => {
  it("share one bubble and one label per assistant turn", async () => {
    const m = await show();
    const frame = m.view.frame();
    expect(frame).toContain("Looking at the code");
    expect(frame).toContain("Now the tests");
    // The turn before "thanks" and the reply after it: two labels, not five.
    expect(labels(frame)).toBe(2);
  });

  it("get their own bubble each when grouping is switched off", async () => {
    const m = await show();
    m.config.set(configWith({ transcript: { groupReplies: false } }));
    await m.settle();
    // Every row is its own labelled bubble (the viewport may show only the last four).
    expect(labels(m.view.frame())).toBeGreaterThan(2);
  });
});

describe("a long turn", () => {
  const LONG = [
    row("u1", { kind: "user", content: "run it" }),
    ...Array.from({ length: 12 }, (_, i) => row(`a${i}`, { content: `step ${i}` })),
  ];
  async function showLong(settings = {}) {
    const m = await mountFeature(transcriptFeature, ["transcript"], { settings, columns: 100 });
    mounted = m;
    m.client.switchSession("s1");
    createRuntimeAdapter(m.client).ingest(view(LONG));
    m.client.flush();
    await m.settle();
    return m;
  }

  it("is cut into pieces under one label, and the piece size is a setting", async () => {
    const m = await showLong({ transcript: { groupChunk: 5 } });
    const frame = m.view.frame();
    expect(frame).toContain("step 11");
    expect(frame).toContain("step 10");
    // The visible piece (steps 10-11) continues the turn: no label of its own.
    expect(labels(frame)).toBe(0);
    m.config.set(configWith({ transcript: { groupChunk: 1000 } }));
    await m.settle();
    await m.view.user.scroll(m.view.getByText("step 11"), -50);
    expect(labels(m.view.frame())).toBe(1);
  });
});
