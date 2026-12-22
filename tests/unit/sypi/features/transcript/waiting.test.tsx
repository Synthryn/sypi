import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onFrame } from "../../../../../apps/sypi/src/state/frame.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountFeature } from "../testing.tsx";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

// A turn paused on the user holds still: no clock or spinner stepping at full speed while nothing
// can happen until the person answers.
const S = "s1";
let seq = 0;
let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;

/** Runs the tickers for `ms`, then draws the frame their steps were scheduled on. */
async function tick(ms: number) {
  vi.advanceTimersByTime(ms);
  await new Promise<void>((resolve) => onFrame(resolve));
  await mounted?.settle();
}

async function mount(settings: Record<string, Record<string, unknown>>) {
  mounted = await mountFeature(
    {
      id: "both",
      install(c) {
        const stops = [transcriptFeature, toolCards].map((f) => f.install(c));
        return () => stops.forEach((stop) => stop?.());
      },
    },
    ["transcript"],
    { columns: 80, rows: 30, settings: { progress: { cardMotion: false }, ...settings } },
  );
  mounted.client.switchSession(S);
  mounted.emit(
    { sessionId: S, seq: ++seq, type: "session.opened", title: "t" },
    { sessionId: S, seq: ++seq, type: "run.started", runId: "r1" },
    { sessionId: S, seq: ++seq, type: "message.started", messageId: "a", role: "assistant" },
    { sessionId: S, seq: ++seq, type: "block.delta", messageId: "a", blockId: "b", text: "hi" },
  );
  await mounted.settle();
  return mounted;
}

const ask = (askId: string, callId: string): UiEvent => ({
  sessionId: S,
  seq: ++seq,
  type: "ask.requested",
  askId,
  callId,
  mode: "single",
  question: "Which one?",
  options: [{ label: "yes", description: "" }],
  recommended: [],
  deadline: null,
});

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 0));
});
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("a turn waiting on the user", () => {
  it("steps its reply clock at the waiting tick while a question is open, and at full speed after", async () => {
    const { view, emit, settle } = await mount({ progress: { tickMs: 50, waitingTickMs: 10_000 } });
    emit(ask("q1", "c1"));
    await settle();
    expect(view.frame()).toContain("0.0s");
    vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 5));
    await tick(300);
    expect(view.frame()).toContain("0.0s");
    expect(view.frame()).not.toContain("5.0s");

    emit({ sessionId: S, seq: ++seq, type: "ask.resolved", askId: "q1" });
    await settle();
    vi.setSystemTime(new Date(2026, 10, 28, 9, 5, 8, 900));
    await tick(100);
    expect(view.frame()).toContain("9.0s");
  });

  it("holds a tool card's spinner on one frame while the question it asked is open", async () => {
    const { view, emit, settle } = await mount({
      progress: { waitingTickMs: 10_000 },
      tools: { spinnerFrames: "\u2460\u2461\u2462\u2463" },
      intent: { spinnerMs: 40 },
    });
    emit(
      {
        sessionId: S,
        seq: ++seq,
        type: "toolcall.started",
        messageId: "a",
        toolCallId: "c1",
        name: "ask",
        input: "{}",
      },
      ask("q1", "c1"),
    );
    await settle();
    const seen = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      await tick(40);
      for (const glyph of view.frame().match(/[\u2460-\u2463]/gu) ?? []) seen.add(glyph);
    }
    expect([...seen]).toEqual(["\u2460"]);

    emit({ sessionId: S, seq: ++seq, type: "ask.resolved", askId: "q1" });
    for (let i = 0; i < 8; i += 1) {
      await tick(40);
      for (const glyph of view.frame().match(/[\u2460-\u2463]/gu) ?? []) seen.add(glyph);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});
