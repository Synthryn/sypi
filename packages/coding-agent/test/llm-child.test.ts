/**
 * The headless cheap-query facility's surviving halves: the static readers
 * (credential validity, cheapest-first provider resolution, the bounded
 * failure ring) and the assistant-text reader. The spawn-capable `cheapQuery`
 * died with the root facade — the session host (`createCheapQueryHost` +
 * `complete` transport seam) replaced it, so the spawn-only cases are gone
 * (see cheap-query.test.ts for the host's transport/structured-output tests).
 */
import { describe, expect, it } from "vitest";
import {
  credentialValid,
  type AuthMap,
  recordCheapQueryFailure,
  recentCheapQueryFailures,
  resolveCheapProvider,
} from "../src/core/cheap-query-readers.ts";
import { createCheapQueryHost, type CheapQueryHostOptions } from "../src/core/cheap-query.ts";
import { extractAssistantText } from "../src/core/subagent-stream.ts";

const NOW = 1_000_000;
const oauth = (): unknown => ({ type: "oauth", access: "tok", expires: NOW + 100_000 });
const apiKey = (): unknown => ({ type: "api_key", key: "sk-test-key" });

/** A JSON-mode assistant `message_end` line carrying `text`. */
function assistantLine(text: string): string {
  return JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text }] },
  });
}

describe("core/llm-child credentialValid", () => {
  it("accepts a non-empty api key and a live/refreshable oauth token", () => {
    expect(credentialValid(apiKey(), NOW)).toBe(true);
    expect(credentialValid(oauth(), NOW)).toBe(true);
    expect(
      credentialValid({ type: "oauth", access: "tok", expires: NOW - 1, refresh: "r" }, NOW),
    ).toBe(true);
  });

  it("rejects junk, empty keys, and expired oauth with no refresh", () => {
    expect(credentialValid(undefined, NOW)).toBe(false);
    expect(credentialValid({ type: "api_key", key: "" }, NOW)).toBe(false);
    expect(credentialValid({ type: "oauth", access: "tok", expires: NOW - 1 }, NOW)).toBe(false);
  });
});

describe("core/llm-child resolveCheapProvider precedence", () => {
  it("prefers subscription OAuth over the metered floor", () => {
    const auth: AuthMap = { minimax: oauth(), openrouter: apiKey() };
    expect(resolveCheapProvider(auth, NOW)?.authKey).toBe("minimax");
  });

  it("prefers the first authed subscription plan in catalog order", () => {
    const auth: AuthMap = { "kimi-coding": oauth(), xai: oauth() };
    expect(resolveCheapProvider(auth, NOW)?.model).toBe("kimi-coding/kimi-for-coding-highspeed");
  });

  it("falls back to the metered floor (deepseek via openrouter) when only it is authed", () => {
    const provider = resolveCheapProvider({ openrouter: apiKey() }, NOW);
    expect(provider?.authKey).toBe("openrouter");
    expect(provider?.model).toContain("deepseek");
  });

  it("returns undefined when nothing is authed", () => {
    expect(resolveCheapProvider({}, NOW)).toBeUndefined();
  });
});

describe("core/llm-child extractAssistantText", () => {
  it("extracts assistant text and skips non-assistant / malformed lines", () => {
    expect(extractAssistantText(assistantLine("hi"))).toBe("hi");
    expect(extractAssistantText('{"type":"message_start"}')).toBeUndefined();
    expect(extractAssistantText("not json")).toBeUndefined();
    expect(extractAssistantText("")).toBeUndefined();
  });

  it("skips tool-call blocks inside an assistant event and keeps only its text", () => {
    const line = JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", name: "read" },
          { type: "text", text: "final answer" },
        ],
      },
    });
    expect(extractAssistantText(line)).toBe("final answer");
  });
});

/** A host whose transport must never be reached — the fail-closed posture. */
function hostOptions(overrides: Partial<CheapQueryHostOptions> = {}): CheapQueryHostOptions {
  return {
    enabled: () => true,
    getLivePrefix: () => undefined,
    complete: async () => {
      throw new Error("the transport must not be reached");
    },
    getSignal: () => undefined,
    getSessionEntries: () => [],
    isUsingOAuth: () => false,
    readBudgetUsd: () => undefined,
    redact: (text) => text,
    ...overrides,
  };
}

describe("core/llm-child cheapQuery host fail-closed", () => {
  it("refuses with no live prefix and never touches the transport (fail-closed)", async () => {
    let complete = false;
    const query = createCheapQueryHost(
      hostOptions({
        complete: async () => {
          complete = true;
          throw new Error("unreachable");
        },
      }),
    );
    expect(await query({ prompt: "hello" })).toEqual({ status: "unavailable", reason: "provider" });
    expect(complete).toBe(false);
  });

  it("refuses an aborted request before the transport (fail-closed)", async () => {
    let complete = false;
    const controller = new AbortController();
    controller.abort();
    const query = createCheapQueryHost(
      hostOptions({
        getSignal: () => controller.signal,
        complete: async () => {
          complete = true;
          throw new Error("unreachable");
        },
      }),
    );
    expect(await query({ prompt: "hello" })).toEqual({
      status: "unavailable",
      reason: "cancelled",
    });
    expect(complete).toBe(false);
  });
});

describe("core/llm-child cheapQuery failure ring", () => {
  // The ring is module-global, so tests assert on deltas / the newest entry
  // rather than absolute contents — prior tests in this file may have written it.
  it("records one failure with provider and reason, oldest first", () => {
    const before = recentCheapQueryFailures().length;
    recordCheapQueryFailure("minimax", "parse", NOW);
    const ring = recentCheapQueryFailures();
    expect(ring.length).toBe(before + 1);
    expect(ring.at(-1)).toEqual({ provider: "minimax", reason: "parse", timestamp: NOW });
  });

  it("bounds the ring to the cap, evicting the oldest failures", () => {
    const total = 25; // comfortably past RECENT_FAILURE_CAP (20)
    for (let t = 1; t <= total; t += 1) {
      recordCheapQueryFailure("openrouter", "timeout", t);
    }
    const ring = recentCheapQueryFailures();
    // Pushing >cap fresh failures fully flushes the ring: only the last 20 remain.
    expect(ring.length).toBe(20);
    expect(ring[0]?.timestamp).toBe(total - 20 + 1);
    expect(ring.at(-1)?.timestamp).toBe(total);
  });
});
