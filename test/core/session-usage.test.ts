import { describe, expect, it } from "vitest";
import { createSessionFold, createTpsTracker, foldSessionUsage } from "../../core/session-usage.ts";
import {
  assistantUsageMessage,
  sessionCost,
  sessionTotals,
} from "../../packages/coding-agent/src/core/session-usage.ts";

/** OAuth predicate fixture: anthropic (subscription) turns bill $0. */
function isAnthropicOAuth(provider: string): boolean {
  return provider === "anthropic";
}

const neverOAuth = (): boolean => false;

describe("core/session-usage sessionTotals", () => {
  it("sums assistant token usage and ignores other entries", () => {
    const entries = [
      { type: "custom", customType: "x", data: {} },
      { type: "message", message: { role: "user", content: "hi" } },
      {
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 1000, output: 500, cacheRead: 100, cacheWrite: 40, cost: { total: 0.3 } },
        },
      },
      {
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 200, output: 300, cacheRead: 50, cacheWrite: 10, cost: { total: 0.12 } },
        },
      },
    ];
    expect(sessionTotals(entries)).toEqual({
      input: 1200,
      output: 800,
      cacheRead: 150,
      cacheWrite: 50,
    });
  });

  it("returns undefined when no assistant messages exist", () => {
    expect(sessionTotals([{ type: "custom", customType: "x", data: {} }])).toBeUndefined();
    expect(sessionTotals([])).toBeUndefined();
  });
});

describe("core/session-usage sessionCost", () => {
  it("counts cost only on non-OAuth (API-billed) turns", () => {
    const entries = [
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-opus",
          usage: { input: 1, output: 1, cacheRead: 0, cost: { total: 5 } },
        },
      },
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "openrouter",
          model: "some-model",
          usage: { input: 1, output: 1, cacheRead: 0, cost: { total: 0.2 } },
        },
      },
    ];
    expect(sessionCost(entries, isAnthropicOAuth)).toBeCloseTo(0.2); // OAuth turn contributes $0
    expect(sessionCost([], isAnthropicOAuth)).toBeUndefined();
  });
});

describe("core/session-usage createTpsTracker", () => {
  it("reports the burst rate over the recent window, not the turn average", () => {
    const tracker = createTpsTracker();
    // turn started 65s ago: an early trickle…
    tracker.sample({ usage: { output: 10 } }, 0);
    tracker.sample({ usage: { output: 50 } }, 1_000);
    // …a 59s tool wait, then a 5s burst of 2500 tokens
    tracker.sample({ usage: { output: 60 } }, 60_000);
    tracker.sample({ usage: { output: 2_560 } }, 65_000);
    // burst rate (2500 / 5s), not the ~39 tok/s turn average
    expect(tracker.rate(65_000)).toBe(500);
  });

  it("decays against now while idle, then to undefined once the window empties", () => {
    const tracker = createTpsTracker();
    tracker.sample({ usage: { output: 100 } }, 0);
    tracker.sample({ usage: { output: 600 } }, 1_000);
    expect(tracker.rate(1_000)).toBe(500);
    // streaming pauses: the same 500-token delta over a growing denominator —
    // the rate decays instead of freezing at the last sample delta
    expect(tracker.rate(2_000)).toBe(250);
    expect(tracker.rate(5_000)).toBe(100);
    expect(tracker.rate(12_000)).toBeUndefined(); // stale past TPS_WINDOW_MS
  });

  it("needs two samples, ignores junk, restarts on a new message and on reset()", () => {
    const tracker = createTpsTracker();
    expect(tracker.rate(0)).toBeUndefined(); // no samples
    tracker.sample({ usage: { output: 100 } }, 0);
    expect(tracker.rate(0)).toBeUndefined(); // one sample → no rate yet
    tracker.sample(null, 500);
    tracker.sample({}, 500);
    tracker.sample({ usage: {} }, 500);
    expect(tracker.rate(500)).toBeUndefined(); // junk never counted
    // cumulative output drops → a new assistant message; the window restarts
    tracker.sample({ usage: { output: 5 } }, 1_000);
    tracker.sample({ usage: { output: 55 } }, 2_000);
    expect(tracker.rate(2_000)).toBe(50);
    tracker.reset();
    expect(tracker.rate(2_000)).toBeUndefined();
  });
});

describe("core/session-usage foldSessionUsage (single-pass)", () => {
  const entries = [
    {
      type: "message",
      message: {
        role: "assistant",
        provider: "openrouter",
        model: "some-model",
        usage: { input: 1000, output: 500, cacheRead: 100, cacheWrite: 40, cost: { total: 0.3 } },
      },
    },
    { type: "custom", customType: "sypi.goal", data: { goal: { text: "ship v1" } } },
    { type: "custom", customType: "sypi.goal", data: { goal: { text: "ship v2" } } },
    { type: "custom", customType: "sypi.subagents.active", data: { name: "codegraph" } },
    { type: "custom", customType: "sypi.fuckit", data: { bypass: true } },
    { type: "custom", customType: "sypi.ultracode", data: { on: true } },
    {
      type: "custom",
      customType: "sypi.subagents.usage",
      data: { active: 2, tokensLast10s: 500, at: 1_000 },
    },
  ];

  it("equals running every per-scan reader independently", () => {
    const fold = foldSessionUsage(entries, 1_000, neverOAuth);
    // totals + cost match the standalone helpers exactly
    expect(fold.totals).toEqual(sessionTotals(entries));
    expect(fold.cost).toBe(sessionCost(entries, neverOAuth));
    // latest-writer standing state
    expect(fold.activeGoal).toBe("ship v2");
    expect(fold.activeAgent).toBe("codegraph");
    expect(fold.fuckit).toBe(true);
    expect(fold.ultracode).toBe(true);
    expect(fold.subagentTps).toBe(50); // 500 / 10s window
  });

  it("honors OAuth (subscription) turns and empty transcripts", () => {
    expect(foldSessionUsage(entries, 1_000, isAnthropicOAuth).cost).toBeCloseTo(0.3); // openrouter billed
    const empty = foldSessionUsage([], 0, neverOAuth);
    expect(empty).toEqual({
      totals: undefined,
      cost: undefined,
      activeGoal: undefined,
      activeAgent: undefined,
      subagentTps: undefined,
      fuckit: false,
      ultracode: false,
    });
  });

  it("drops a stale subagent heartbeat but keeps the now-independent fields", () => {
    // 40s past the heartbeat's `at` → stale (>30s) → no tok/s, rest unchanged
    const fold = foldSessionUsage(entries, 41_000, neverOAuth);
    expect(fold.subagentTps).toBeUndefined();
    expect(fold.activeGoal).toBe("ship v2");
  });

  it("createSessionFold reuses the walk for an unchanged transcript, re-derives tok/s", () => {
    const reader = createSessionFold();
    const first = reader.read(entries, 1_000, neverOAuth);
    expect(first.subagentTps).toBe(50);
    // same array identity → cached walk, but a later `now` re-derives staleness
    const stale = reader.read(entries, 41_000, neverOAuth);
    expect(stale.subagentTps).toBeUndefined();
    expect(stale.activeGoal).toBe("ship v2");
    // a grown transcript busts the cache
    const grown = [
      ...entries,
      { type: "custom", customType: "sypi.fuckit", data: { bypass: false } },
    ];
    expect(reader.read(grown, 1_000, neverOAuth).fuckit).toBe(false);
  });
});

describe("core/session-usage assistantUsageMessage", () => {
  it("narrows an assistant message with usage and rejects everything else", () => {
    const msg = assistantUsageMessage({
      type: "message",
      message: { role: "assistant", provider: "openai", model: "gpt", usage: { input: 5 } },
    });
    expect(msg?.usage["input"]).toBe(5);
    expect(msg?.record["provider"]).toBe("openai");

    expect(assistantUsageMessage(null)).toBeUndefined();
    expect(assistantUsageMessage({ type: "custom" })).toBeUndefined();
    expect(
      assistantUsageMessage({ type: "message", message: { role: "user", content: "hi" } }),
    ).toBeUndefined();
    expect(
      assistantUsageMessage({ type: "message", message: { role: "assistant" } }),
    ).toBeUndefined();
  });
});
