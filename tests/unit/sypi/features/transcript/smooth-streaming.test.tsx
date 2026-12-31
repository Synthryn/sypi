import { describe, expect, it } from "vitest";
import { nextReveal } from "../../../../../apps/sypi/src/features/transcript/reveal.ts";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../testing.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const S = "s1";
/** Many lines: the pace is by line, and each step shows a part of what is left. */
const REPLY = `${"alpha\n".repeat(200)}OMEGA\n`;

async function stream(settings: Record<string, Record<string, unknown>>, finish = false) {
  const m = await mountFeature(transcriptFeature, ["transcript"], {
    settings,
    columns: 120,
    rows: 30,
  });
  m.emit(
    { sessionId: S, seq: 1, type: "session.opened", title: "T" },
    { sessionId: S, seq: 2, type: "run.started", runId: "r" },
    { sessionId: S, seq: 2, type: "message.started", messageId: "a", role: "assistant" },
    { sessionId: S, seq: 3, type: "block.delta", messageId: "a", blockId: "b", text: "Hi." },
  );
  m.client.switchSession(S);
  await m.settle();
  m.emit({ sessionId: S, seq: 4, type: "block.delta", messageId: "a", blockId: "b", text: REPLY });
  if (finish) m.emit({ sessionId: S, seq: 5, type: "run.finished", runId: "r", status: "done" });
  await m.settle();
  return m;
}

describe("nextReveal", () => {
  it("paces a burst but clears a backlog quickly, and never cuts a surrogate pair", () => {
    const text = "x".repeat(1000);
    expect(nextReveal(text, 0, 40)).toBeLessThan(100);
    expect(nextReveal(text, 0, 40)).toBeGreaterThan(0);
    expect(nextReveal(text, 1000, 40)).toBe(1000);
    expect(nextReveal(text, 0, 700)).toBe(1000);
    expect(nextReveal("a\u{1F600}b", 1, 1)).toBe(3);
  });
});

describe("transcript.smoothStreaming", () => {
  it("shows a streamed burst gradually, then all of it", async () => {
    const m = await stream({ transcript: { smoothStreaming: true } });
    try {
      expect(m.view.frame()).not.toContain("OMEGA");
      await eventually(async () => {
        await m.settle();
        expect(m.view.frame()).toContain("OMEGA");
      });
    } finally {
      await m.view.unmount();
    }
  });

  it("shows the burst at once when off, under reduced motion, and when the reply has finished", async () => {
    for (const [settings, finish] of [
      [{}, false],
      [{ transcript: { smoothStreaming: true }, progress: { reduceMotion: true } }, false],
      [{ transcript: { smoothStreaming: true } }, true],
    ] as const) {
      const m = await stream(settings, finish);
      try {
        expect(m.view.frame()).toContain("OMEGA");
      } finally {
        await m.view.unmount();
      }
    }
  });
});

describe("text shown during a pause", () => {
  it("stays when the next piece arrives", async () => {
    const m = await stream({});
    try {
      m.emit({
        sessionId: S,
        seq: 6,
        type: "block.delta",
        messageId: "a",
        blockId: "b",
        text: "\nZEBRA",
      });
      await eventually(async () => {
        await m.settle();
        expect(m.view.frame()).toContain("ZEBRA");
      });
      m.emit({
        sessionId: S,
        seq: 7,
        type: "block.delta",
        messageId: "a",
        blockId: "b",
        text: " more",
      });
      await m.settle();
      expect(m.view.frame()).toContain("ZEBRA");
    } finally {
      await m.view.unmount();
    }
  });
});
