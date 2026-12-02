import { afterEach, describe, expect, it } from "vitest";
import {
  createRuntimeAdapter,
  type RuntimeEntry,
} from "../../../../../apps/sypi/src/runtime/adapter.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createGrouper } from "../../../../../apps/sypi/src/features/transcript/groups.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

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
    ...Array.from({ length: 16 }, (_, i) => row(`a${i}`, { content: `step ${i}` })),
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
    const m = await showLong({ transcript: { groupChunk: 8 } });
    const frame = m.view.frame();
    expect(frame).toContain("step 15");
    expect(frame).toContain("step 14");
    // The visible piece (steps 8-15) continues the turn: no label of its own.
    expect(labels(frame)).toBe(0);
    m.config.set(configWith({ transcript: { groupChunk: 1000 } }));
    await m.settle();
    await m.view.user.scroll(m.view.getByText("step 15"), -50);
    expect(labels(m.view.frame())).toBe(1);
  });
});

describe("grouping a long session", () => {
  it("looks each reply up from its neighbour, not by searching the session's ids", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.switchSession("s1");
    let seq = 0;
    for (let n = 0; n < 200; n++) {
      const role = n % 2 === 0 ? "user" : "assistant";
      client.push(
        { sessionId: "s1", seq: ++seq, type: "message.started", messageId: `m${n}`, role },
        {
          sessionId: "s1",
          seq: ++seq,
          type: "block.delta",
          messageId: `m${n}`,
          blockId: `b${n}`,
          text: "x",
        },
      );
    }
    client.flush();
    const state = client.get();
    const ids = state.entities.sessions["s1"]?.messageIds ?? [];
    let searches = 0;
    Object.defineProperty(ids, "indexOf", {
      value: () => {
        searches++;
        return -1;
      },
    });
    const groups = createGrouper()(state, "s1", ids, true, 50);
    expect(groups).toHaveLength(200);
    expect(searches).toBe(0);
  });
});
