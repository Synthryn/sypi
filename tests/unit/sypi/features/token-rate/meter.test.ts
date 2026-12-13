import { describe, expect, it } from "vitest";
import { createRateMeter } from "../../../../../apps/sypi/src/features/token-rate/meter.ts";

function clocked() {
  let t = 0;
  const meter = createRateMeter({ now: () => t });
  /** Streams `tokPerSec` for `seconds`, one chunk every 250 ms. */
  const stream = (tokPerSec: number, seconds: number): void => {
    for (let i = 0; i < seconds * 4; i++) {
      t += 250;
      meter.feed((tokPerSec * 4) / 4);
    }
  };
  return {
    meter,
    stream,
    advance: (ms: number) => void (t += ms),
  };
}

describe("token rate meter", () => {
  it("reads a steady stream as its token rate, counting four characters a token", () => {
    const c = clocked();
    c.meter.feed(1);
    c.stream(40, 6);
    expect(c.meter.rate()).toBeGreaterThanOrEqual(38);
    expect(c.meter.rate()).toBeLessThanOrEqual(42);
  });

  it("does not count the silence of a tool wait as streaming time", () => {
    const c = clocked();
    c.meter.feed(1);
    c.stream(40, 3);
    c.advance(10_000);
    expect(c.meter.rate()).toBeUndefined();
    c.meter.feed(1);
    c.stream(40, 2);
    expect(c.meter.rate()).toBeGreaterThanOrEqual(38);
    expect(c.meter.rate()).toBeLessThanOrEqual(42);
  });

  it("shows nothing for a first chunk of 96 characters or more", () => {
    const c = clocked();
    c.advance(5_000);
    c.meter.feed(400);
    c.advance(1_500);
    expect(c.meter.rate()).toBeUndefined();
    expect(c.meter.last()).toBeUndefined();
  });

  it("waits for a second of flow and 24 tokens before showing a figure", () => {
    const c = clocked();
    c.meter.feed(1);
    c.advance(100);
    c.meter.feed(400);
    expect(c.meter.rate()).toBeUndefined();
    const slow = clocked();
    slow.meter.feed(1);
    slow.advance(1_200);
    slow.meter.feed(60);
    expect(slow.meter.rate()).toBeUndefined();
    slow.advance(500);
    slow.meter.feed(60);
    expect(slow.meter.rate()).toBeGreaterThan(0);
  });

  it("follows the last three seconds, not the average of the turn", () => {
    const c = clocked();
    c.meter.feed(1);
    c.stream(100, 6);
    c.stream(10, 4);
    expect(c.meter.rate()).toBeGreaterThanOrEqual(9);
    expect(c.meter.rate()).toBeLessThanOrEqual(11);
  });

  it("keeps the last live figure after the stream stops, until reset", () => {
    const c = clocked();
    c.meter.feed(1);
    c.stream(40, 3);
    c.advance(60_000);
    expect(c.meter.rate()).toBeUndefined();
    expect(c.meter.last()).toBeGreaterThanOrEqual(38);
    c.meter.reset();
    expect(c.meter.last()).toBeUndefined();
  });
});
