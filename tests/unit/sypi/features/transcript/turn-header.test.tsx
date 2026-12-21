import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Receipt } from "../../../../../apps/sypi/src/runtime/saved-requests.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { createTranscriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import {
  cacheOf,
  speedOf,
  tokensOf,
} from "../../../../../apps/sypi/src/features/transcript/turn-meta.ts";
import { timeText } from "../../../../../apps/sypi/src/features/transcript/turn-header.tsx";

const S = "s1";
let seq = 0;
const turn = (n: number, text = `question ${n}`): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `u${n}`, role: "user" },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId: `u${n}`, blockId: `ub${n}`, text },
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `a${n}`, role: "assistant" },
  {
    sessionId: S,
    seq: ++seq,
    type: "block.delta",
    messageId: `a${n}`,
    blockId: `ab${n}`,
    text: `answer ${n}`,
  },
];

const receipt = (counts: Record<string, number>): Receipt => ({
  status: "available",
  calls: [
    {
      effectId: "e1",
      provider: "p",
      request: 1,
      outcome: null,
      status: "available",
      sequence: null,
      costUsd: null,
      finishedAt: null,
      startedAt: null,
      firstTokenAt: null,
      counts: Object.entries(counts).map(([field, value]) => ({ field, value })),
      reviewer: undefined,
    },
  ],
});

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  counts?: Record<string, number>,
) {
  const saved = {
    page: async () => ({ requests: [], cursor: undefined }),
    receipt: async () => receipt(counts ?? {}),
  };
  const feature = createTranscriptFeature({
    runtime: () => ({
      history: undefined,
      savedRequests: counts === undefined ? undefined : saved,
    }),
  });
  mounted = await mountFeature(feature, ["transcript"], { settings, columns: 100, rows: 24 });
  mounted.app.set((state) => ({
    ...state,
    runtime: { profile: "p", workspace: "/w", model: "gpt-test" },
  }));
  mounted.client.switchSession(S);
  // The session opens empty, as it does for a conversation about to start.
  mounted.emit({ sessionId: S, seq: ++seq, type: "session.opened", title: "t" });
  return mounted;
}

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 0));
});
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.view.unmount();
  mounted = undefined;
});

const at = (h: number, m: number) => new Date(2026, 10, 28, h, m).getTime();

describe("turn headers", () => {
  it("reads 12-hour AM/PM by default and 24-hour when chosen", () => {
    const turns = configWith({}).turns;
    expect(timeText(at(14, 5), at(14, 5), turns)).toBe("2:05 PM");
    expect(timeText(at(0, 7), at(0, 7), turns)).toBe("12:07 AM");
    expect(timeText(at(12, 0), at(12, 0), turns)).toBe("12:00 PM");
    const h24 = configWith({ turns: { clock: "24h" } }).turns;
    expect(timeText(at(14, 5), at(14, 5), h24)).toBe("14:05");
  });

  it("shows the clock time and the model beside the names, and settings change them", async () => {
    const { view, emit, config, settle } = await mount();
    emit(...turn(1));
    await settle();
    expect(view.frame()).toMatch(/gpt-test\s+(?:·\s+\S+\s+)*(?<!0)9:05 AM/u);
    config.set(configWith({ turns: { clock: "24h", model: false } }));
    await settle();
    expect(view.frame()).toContain("09:05");
    expect(view.frame()).not.toContain("AM");
    expect(view.frame()).not.toContain("gpt-test");
    config.set(configWith({ turns: { timestamps: "off" } }));
    await settle();
    expect(view.frame()).not.toContain("9:05");
  });

  it("times a turn that was already running when the session was first seen, but not its saved history", async () => {
    mounted = await mountFeature(createTranscriptFeature(), ["transcript"], {
      columns: 100,
      rows: 24,
    });
    mounted.client.switchSession(S);
    mounted.emit(
      { sessionId: S, seq: ++seq, type: "session.opened", title: "t" },
      { sessionId: S, seq: ++seq, type: "run.started", runId: "r1" },
      ...turn(1),
    );
    mounted.client.setHistory(S, [{ id: "old", role: "user", text: "saved question" }]);
    await mounted.settle();
    const frame = mounted.view.frame();
    expect(frame.match(/9:05 AM/gu)).toHaveLength(2);
  });

  it("counts how long ago in relative mode", async () => {
    const { view, emit, settle, config } = await mount({ turns: { timestamps: "relative" } });
    emit(...turn(1));
    await settle();
    expect(view.frame()).toContain("just now");
    vi.setSystemTime(new Date(2026, 10, 28, 9, 12, 0));
    // Headers are drawn on a change, not on a clock: a settings change is what draws them again.
    config.set((current) => ({ ...current }));
    await settle();
    expect(view.frame()).toContain("7m ago");
  });

  it("does not guess the time of saved history that arrives in one batch", async () => {
    const { view, emit, settle } = await mount();
    emit(...[1, 2, 3, 4, 5].flatMap((n) => turn(n)));
    await settle();
    expect(view.frame()).toContain("question 5");
    expect(view.frame()).not.toContain("9:05");
  });

  it("shows how long a reply took and the tokens its receipt reports once the run ends", async () => {
    const { view, emit, client, settle } = await mount({}, { totalTokens: 1234 });
    emit({ sessionId: S, seq: ++seq, type: "run.started", runId: "r1" }, ...turn(1));
    await settle();
    vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 3, 200));
    emit({ sessionId: S, seq: ++seq, type: "run.finished", runId: "r1", status: "done" });
    await vi.waitFor(() => expect(client.get().entities.runs["r1"]?.status).toBe("done"));
    await settle();
    await vi.waitFor(async () => {
      await settle();
      expect(view.frame()).toContain("1.2k tokens");
    });
    // The mark and the facts share one row, directly above the reply text.
    const rows = view.frame().split("\n");
    const head = rows.findIndex((line) => line.includes("1.2k tokens"));
    expect(rows[head]).toMatch(/\u25c7\s+\S+.*3\.2s.*1\.2k tokens/u);
    expect(rows[head + 1]).toContain("answer 1");
  });

  it("adds a reply's counts from the fields the provider reports", () => {
    expect(tokensOf(receipt({ inputTokens: 10, outputTokens: 5 }))).toBe(15);
    expect(tokensOf(receipt({ totalTokens: 40, inputTokens: 10 }))).toBe(40);
    expect(tokensOf(receipt({ cachedInputTokens: 3 }))).toBeUndefined();
  });

  it("reads the cache a reply used, and nothing when no call reports cache reads", () => {
    expect(cacheOf(receipt({ inputTokens: 100, cacheReadInputTokens: 0 }))).toEqual({
      input: 100,
      cacheRead: 0,
    });
    expect(cacheOf(receipt({ inputTokens: 100, cachedInputTokens: 60 }))).toEqual({
      input: 100,
      cacheRead: 60,
    });
    expect(cacheOf(receipt({ inputTokens: 100 }))).toEqual({});
  });
});

describe("reply footnote items", () => {
  const timed = (): Receipt => {
    const base = receipt({ outputTokens: 100, totalTokens: 150 });
    const [call] = base.calls;
    return {
      ...base,
      calls:
        call === undefined
          ? []
          : [{ ...call, costUsd: 0.0123, startedAt: 1000, firstTokenAt: 1400, finishedAt: 3400 }],
    };
  };

  it("reads cost, time to first word and output speed from a timed receipt", () => {
    expect(speedOf(timed())).toEqual({ cost: 0.0123, ttftMs: 400, tokensPerSecond: 50 });
    expect(speedOf(receipt({ outputTokens: 100 }))).toEqual({});
  });

  it("shows the items the setting names, in its order, and skips unknown ones", async () => {
    const config = configWith({
      transcript: { replyFootnote: true, replyFootnoteItems: "tps, cost,ttft,nonsense,time" },
    });
    const { footnoteParts } =
      await import("../../../../../apps/sypi/src/features/transcript/reply-footnote.tsx");
    const meta = { startedAt: 0, endedAt: 7000, cost: 0.0123, ttftMs: 400, tokensPerSecond: 50 };
    expect(footnoteParts(meta, config)).toEqual([
      "50.0 tok/s",
      "$0.0123",
      "first word 0.4s",
      "7.0s",
    ]);
    expect(footnoteParts({ startedAt: 0, endedAt: 7000 }, config)).toEqual(["7.0s"]);
  });
});

describe("reply footnote", () => {
  const finished = async (
    settings: Record<string, Record<string, unknown>>,
    counts: Record<string, number>,
  ) => {
    const t = await mount(settings, counts);
    t.emit({ sessionId: S, seq: ++seq, type: "run.started", runId: "r1" }, ...turn(1));
    await t.settle();
    vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 7));
    t.emit({ sessionId: S, seq: ++seq, type: "run.finished", runId: "r1", status: "done" });
    await vi.waitFor(() => expect(t.client.get().entities.runs["r1"]?.status).toBe("done"));
    return t;
  };

  it("is off by default, and when on shows the time, tokens and a cache miss under the reply", async () => {
    const counts = { totalTokens: 900, inputTokens: 800, cacheReadInputTokens: 0 };
    const off = await finished({}, counts);
    await vi.waitFor(async () => {
      await off.settle();
      expect(off.view.frame()).toContain("900 tokens");
    });
    expect(off.view.frame()).not.toContain("cache miss");
    off.config.set(configWith({ transcript: { replyFootnote: true } }));
    await off.settle();
    await vi.waitFor(async () => {
      await off.settle();
      expect(off.view.frame()).toMatch(/7\.0s\s+·\s+900 tokens\s+·\s+cache miss/u);
    });
  });

  it("says Stopped under a stopped reply, with the footnote setting off or on", async () => {
    for (const replyFootnote of [false, true]) {
      seq = 0;
      vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 0));
      const t = await mount({ transcript: { replyFootnote } }, { totalTokens: 900 });
      t.emit({ sessionId: S, seq: ++seq, type: "run.started", runId: "r1" }, ...turn(1));
      await t.settle();
      vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 7));
      t.emit({ sessionId: S, seq: ++seq, type: "run.finished", runId: "r1", status: "cancelled" });
      await vi.waitFor(async () => {
        await t.settle();
        expect(t.view.frame()).toMatch(replyFootnote ? /Stopped\s+·\s+7\.0s/u : /Stopped/u);
      });
      await t.view.unmount();
      mounted = undefined;
    }
  });

  it("says nothing of a stop under a reply that finished", async () => {
    const t = await finished({}, { totalTokens: 900 });
    await vi.waitFor(async () => {
      await t.settle();
      expect(t.view.frame()).toContain("900 tokens");
    });
    expect(t.view.frame()).not.toContain("Stopped");
  });

  it("leaves the marker out when the provider read from its cache", async () => {
    const t = await finished(
      { transcript: { replyFootnote: true } },
      { totalTokens: 900, inputTokens: 800, cacheReadInputTokens: 500 },
    );
    await vi.waitFor(async () => {
      await t.settle();
      expect(t.view.frame()).toMatch(/7\.0s\s+·\s+900 tokens/u);
    });
    expect(t.view.frame()).not.toContain("cache miss");
  });
});
