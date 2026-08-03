import type { Api, AssistantMessage, Model } from "@synthryn/sypi-ai";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import { createCheapQueryHost, type CheapQueryHostOptions } from "../src/core/cheap-query.ts";
import { createLiveSideRequestPrefix } from "../src/core/side-request.ts";

function model(provider: string, id: string, price: number): Model<Api> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider,
    baseUrl: "https://host-owned.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: price, output: price, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 16_000,
    maxTokens: 2_000,
  };
}

function answer(selected: Model<Api>, text: string, cost = 0): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: selected.api,
    provider: selected.provider,
    model: selected.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
    },
    stopReason: "stop",
    timestamp: 1,
  };
}

function options(overrides: Partial<CheapQueryHostOptions> = {}): CheapQueryHostOptions {
  const selected = model("paid", "main", 0.1);
  const prefix = createLiveSideRequestPrefix(
    selected,
    {
      systemPrompt: "live system",
      messages: [{ role: "user", content: "main request", timestamp: 0 }],
    },
    { providerCacheKey: "main-session", cacheRetention: "short", transport: "sse" },
  );
  if (prefix === undefined) throw new Error("expected live prefix");
  return {
    enabled: () => true,
    getLivePrefix: () => prefix,
    complete: async (live) => answer(live.model, "ok"),
    getSignal: () => undefined,
    getSessionEntries: () => [],
    isUsingOAuth: () => false,
    readBudgetUsd: () => undefined,
    redact: (text) => text,
    now: () => 1,
    ...overrides,
  };
}

describe("host-owned cheap query", () => {
  it("refuses when host network policy disables background queries", async () => {
    const complete = vi.fn<CheapQueryHostOptions["complete"]>();
    const query = createCheapQueryHost(options({ enabled: () => false, complete }));

    expect(await query({ prompt: "classify" })).toEqual({
      status: "unavailable",
      reason: "disabled",
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it("appends to the immutable live prefix and reuses host cache affinity", async () => {
    const complete = vi.fn<CheapQueryHostOptions["complete"]>(async (prefix) =>
      answer(prefix.model, "done"),
    );
    const signal = new AbortController().signal;
    const hostOptions = options({ complete, getSignal: () => signal });
    const prefix = hostOptions.getLivePrefix();
    if (prefix === undefined) throw new Error("expected live prefix");
    const query = createCheapQueryHost(hostOptions);

    expect(await query({ prompt: "classify", system: "return one word" })).toMatchObject({
      status: "ok",
      text: "done",
      receipt: { state: "uncached", cacheRead: 0, cacheWrite: 0, uncachedInput: 1 },
    });
    expect(complete).toHaveBeenCalledWith(
      prefix,
      {
        systemPrompt: "live system",
        messages: [
          { role: "user", content: "main request", timestamp: 0 },
          { role: "user", content: "return one word\n\nclassify", timestamp: 1 },
        ],
      },
      {
        cacheRetention: "short",
        maxTokens: 512,
        sessionId: "main-session",
        signal,
        transport: "sse",
      },
    );
    expect(Object.isFrozen(prefix)).toBe(true);
    expect(Object.isFrozen(prefix.context.messages)).toBe(true);
  });

  it("refuses before provider access when live session spend reaches the profile cap", async () => {
    const complete = vi.fn<CheapQueryHostOptions["complete"]>();
    const query = createCheapQueryHost(
      options({
        readBudgetUsd: () => 1,
        getSessionEntries: () => [
          {
            type: "message",
            message: {
              role: "assistant",
              provider: "paid",
              model: "main",
              usage: { cost: { total: 1 } },
            },
          },
        ],
        complete,
      }),
    );

    expect(await query({ prompt: "classify" })).toEqual({
      status: "unavailable",
      reason: "budget",
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it("accounts background calls against later calls", async () => {
    const selected = model("paid", "cheap", 0.1);
    const query = createCheapQueryHost(
      options({
        readBudgetUsd: () => 0.5,
        complete: async () => answer(selected, "done", 0.5),
      }),
    );

    expect(await query({ prompt: "first" })).toMatchObject({ status: "ok" });
    expect(await query({ prompt: "second" })).toEqual({ status: "unavailable", reason: "budget" });
  });

  it("binds host cancellation and never starts an aborted request", async () => {
    const controller = new AbortController();
    controller.abort();
    const complete = vi.fn<CheapQueryHostOptions["complete"]>();
    const query = createCheapQueryHost(options({ getSignal: () => controller.signal, complete }));

    expect(await query({ prompt: "classify" })).toEqual({
      status: "unavailable",
      reason: "cancelled",
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it("validates structured output and redacts text before crossing the extension boundary", async () => {
    const selected = model("paid", "cheap", 0.1);
    const secret = "sk-ant-abcdefghijklmnopqrstuvwxyz";
    const query = createCheapQueryHost(
      options({
        complete: async () => answer(selected, JSON.stringify({ verdict: secret })),
        redact: (text) => text.replace(secret, "[redacted]"),
      }),
    );

    const result = await query({
      prompt: "classify",
      schema: Type.Object({ verdict: Type.String() }),
    });
    expect(result).toMatchObject({ status: "ok", text: '{"verdict":"[redacted]"}' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(selected.provider);
  });

  it("projects provider failures to one non-sensitive reason", async () => {
    const query = createCheapQueryHost(
      options({
        complete: async () => {
          throw new Error("credential provider-secret rejected by https://private.invalid");
        },
      }),
    );

    const result = await query({ prompt: "classify" });
    expect(result).toEqual({ status: "unavailable", reason: "failed" });
    expect(JSON.stringify(result)).not.toContain("provider-secret");
    expect(JSON.stringify(result)).not.toContain("private.invalid");
  });
});
