import { afterEach, describe, expect, it, vi } from "vitest";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { everyShared, pollShared, setPollFocus } from "../../../../../apps/sypi/src/state/frame.ts";
import { committedLength } from "../../../../../apps/sypi/src/features/transcript/reveal.ts";

afterEach(() => {
  setPollFocus(true);
  vi.useRealTimers();
});

const drawn = (text: string) => text.slice(0, committedLength(text));
const delta = (seq: number) =>
  ({ sessionId: "s", seq, type: "block.delta", messageId: "m", blockId: "b", text: "x" }) as const;

describe("what of a streaming reply is drawn", () => {
  it("holds a half line back, but never leaves a reply blank", () => {
    expect(drawn("Hello wor")).toBe("Hello wor");
    expect(drawn("one\ntwo **bo")).toBe("one\n");
  });

  it("holds a growing table until something follows it", () => {
    expect(drawn("intro\n\n| a | b |\n| - | - |\n| 1")).toBe("intro\n\n");
    const done = "intro\n\n| a |\n| - |\n\nafter\n";
    expect(drawn(done)).toBe(done);
  });

  it("does not take a pipe line inside a code fence for a table", () => {
    expect(drawn("```sh\n| grep x\n")).toBe("```sh\n| grep x\n");
  });

  it("shows a very long line in batches, cut between words", () => {
    const shown = drawn(`one\n${"word ".repeat(50)}`);
    expect(shown.length).toBeGreaterThan(100);
    expect(shown.endsWith("word ")).toBe(true);
  });
});

describe("how often streaming and idling wake the client", () => {
  it("batches text on a slower step, and hurries for anything else", () => {
    const asked: boolean[] = [];
    let cancelled = 0;
    const client = createClientStore({
      schedule: (_flush, streaming) => {
        asked.push(streaming);
        return () => (cancelled += 1);
      },
    });
    client.push(delta(1));
    client.push(delta(2));
    expect(asked).toEqual([true]);
    client.push({ sessionId: "s", seq: 3, type: "session.opened", title: "t" });
    expect(asked).toEqual([true, false]);
    expect(cancelled).toBe(1);
  });

  it("shares one timer a period", () => {
    vi.useFakeTimers();
    const a = everyShared(1000, () => undefined);
    const b = everyShared(1000, () => undefined);
    expect(vi.getTimerCount()).toBe(1);
    a();
    b();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rests the file polls while the terminal is unfocused and looks once on return", () => {
    vi.useFakeTimers();
    const look = vi.fn<() => void>();
    const stop = pollShared(look);
    setPollFocus(false);
    vi.advanceTimersByTime(10_000);
    expect(look).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    setPollFocus(true);
    expect(look).toHaveBeenCalledTimes(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
