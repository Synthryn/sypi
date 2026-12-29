import { expect, it, vi } from "vitest";
import { createSafeProgress } from "../../../../../packages/runtime/src/providers/_shared/safe-progress.ts";

it("publishes a long reply at a fixed rate, never with the key, and whole at the end", () => {
  vi.useFakeTimers();
  try {
    const shown: string[] = [];
    const project = createSafeProgress("sk-secret-key", (text) => shown.push(text));
    const long = "a".repeat(20_000);
    expect(project(long)).toBe(true);
    expect(project(`${long}b`)).toBe(true);
    expect(shown).toHaveLength(1);
    vi.advanceTimersByTime(50);
    project(`${long}bc`);
    expect(shown.at(-1)).toBe(`${long}bc`);
    expect(project(`${long}bcd`, true)).toBe(true);
    expect(shown.at(-1)).toBe(`${long}bcd`);
    expect(project(`${long}sk-secret-key`, true)).toBe(false);
    expect(shown.join("")).not.toContain("sk-secret-key");
  } finally {
    vi.useRealTimers();
  }
});

it("flushes the text the pace skipped when a request ends early, still withholding a split key", () => {
  vi.useFakeTimers();
  try {
    const shown: string[] = [];
    const project = createSafeProgress("sk-secret-key", (text) => shown.push(text));
    const long = "a".repeat(20_000);
    project(long);
    project(`${long}bc sk-sec`);
    project.flush?.();
    expect(shown.at(-1)).toBe(`${long}bc `);
    project.flush?.();
    expect(shown).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it("builds a long reply only when it is going to look at it", () => {
  vi.useFakeTimers();
  try {
    const shown: string[] = [];
    const project = createSafeProgress("sk-secret-key", (text) => shown.push(text));
    let built = 0;
    let reply = "a".repeat(20_000);
    const push = (piece: string) => {
      reply += piece;
      return project(
        () => {
          built += 1;
          return reply;
        },
        false,
        reply.length,
      );
    };
    push("b");
    push("c");
    push("d");
    expect(built).toBe(1);
    project.flush?.();
    expect(built).toBe(2);
    expect(shown.at(-1)).toBe(reply);
  } finally {
    vi.useRealTimers();
  }
});
