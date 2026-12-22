import type { VirtualFeedHandle } from "@synthryn/sytui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  glideToTail,
  pillText,
  unreadSince,
} from "../../../../../apps/sypi/src/features/transcript/jump.ts";

afterEach(() => vi.useRealTimers());

function handle(landsAfter = 1) {
  const log = { moved: 0, jumps: 0 };
  const feed = {
    jumpToTail: () => void (log.jumps += 1),
    scrollBy: (delta: number) => void (log.moved += delta),
    scrollToIndex: () => undefined,
    isAtTail: () => log.jumps >= landsAfter,
  } satisfies VirtualFeedHandle;
  return { feed, log };
}

describe("jump pill state", () => {
  it("counts what arrived since the live end was left, never below zero", () => {
    expect(unreadSince(12, 10)).toBe(2);
    expect(unreadSince(10, 10)).toBe(0);
    expect(unreadSince(8, 10)).toBe(0);
  });

  it("shows the count only when there is one, and caps it", () => {
    expect(pillText("Jump to live", 0)).toBe("Jump to live");
    expect(pillText("Jump to live", 3)).toBe("Jump to live  3");
    expect(pillText("Jump to live", 240)).toBe("Jump to live  99+");
  });
});

describe("gliding to the live end", () => {
  it("is the plain jump at 0 ms (reduced motion)", () => {
    vi.useFakeTimers();
    const { feed, log } = handle();
    glideToTail(feed, 0);
    expect(log).toEqual({ moved: 0, jumps: 1 });
    vi.advanceTimersByTime(100);
    expect(log).toEqual({ moved: 0, jumps: 1 });
  });

  it("scrolls in eased steps within one viewport, then lands with the jump", () => {
    vi.useFakeTimers();
    const { feed, log } = handle();
    glideToTail(feed, 60);
    expect(log.jumps).toBe(0);
    vi.advanceTimersByTime(160);
    expect(log.jumps).toBe(1);
    expect(log.moved).toBeGreaterThan(0);
    expect(log.moved).toBeLessThanOrEqual(1);
  });

  it("asks again until the feed reports the end, and stops asking once it does", () => {
    vi.useFakeTimers();
    const { feed, log } = handle(3);
    glideToTail(feed, 0);
    vi.advanceTimersByTime(500);
    expect(log.jumps).toBe(3);
  });

  it("stops when cancelled: no jump, no more steps", () => {
    vi.useFakeTimers();
    const { feed, log } = handle();
    const cancel = glideToTail(feed, 60);
    cancel();
    vi.advanceTimersByTime(120);
    expect(log).toEqual({ moved: 0, jumps: 0 });
  });
});
