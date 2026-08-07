import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, AssistantMessage, Model } from "@synthryn/sypi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readAuthMap,
  readAuthStore,
  recentCheapQueryFailures,
} from "../src/core/cheap-query-readers.ts";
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

  it("holds the cap when overlapping requests race the budget check", async () => {
    const selected = model("paid", "cheap", 0.1);
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const complete = vi.fn<CheapQueryHostOptions["complete"]>(async () => {
      await firstGate;
      return answer(selected, "done", 0.5);
    });
    const query = createCheapQueryHost(options({ readBudgetUsd: () => 0.5, complete }));

    // Both issued before the first completes: without serialization both pass
    // the budget check and both spend against a cap that admits one.
    const first = query({ prompt: "first" });
    const second = query({ prompt: "second" });
    releaseFirst?.();

    expect(await first).toMatchObject({ status: "ok" });
    expect(await second).toEqual({ status: "unavailable", reason: "budget" });
    expect(complete).toHaveBeenCalledTimes(1);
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

describe("host-owned cheap query failure ring", () => {
  // The ring is module-global, so tests assert on deltas / the newest entry
  // rather than absolute contents — prior tests in this file may have written it.
  it("records a transport throw for /doctor to surface", async () => {
    const query = createCheapQueryHost(
      options({
        complete: async () => {
          throw new Error("transport down");
        },
      }),
    );

    const before = recentCheapQueryFailures().length;
    expect(await query({ prompt: "classify" })).toEqual({
      status: "unavailable",
      reason: "failed",
    });
    const ring = recentCheapQueryFailures();
    expect(ring.length).toBe(before + 1);
    expect(ring.at(-1)).toEqual({ provider: "paid", reason: "error", timestamp: 1 });
  });

  it("records an error stop as error and an off-schema answer as parse", async () => {
    const selected = model("paid", "cheap", 0.1);
    const errorStop = createCheapQueryHost(
      options({ complete: async () => ({ ...answer(selected, "x"), stopReason: "error" }) }),
    );
    await errorStop({ prompt: "classify" });
    expect(recentCheapQueryFailures().at(-1)).toEqual({
      provider: "paid",
      reason: "error",
      timestamp: 1,
    });

    const offSchema = createCheapQueryHost(
      options({ complete: async () => answer(selected, "not json") }),
    );
    await offSchema({ prompt: "classify", schema: Type.Object({ verdict: Type.String() }) });
    expect(recentCheapQueryFailures().at(-1)).toEqual({
      provider: "paid",
      reason: "parse",
      timestamp: 1,
    });
  });

  it("does not record refusals: disabled, cancelled, or no live prefix", async () => {
    const before = recentCheapQueryFailures().length;
    await createCheapQueryHost(options({ enabled: () => false }))({ prompt: "classify" });
    const controller = new AbortController();
    controller.abort();
    await createCheapQueryHost(options({ getSignal: () => controller.signal }))({
      prompt: "classify",
    });
    await createCheapQueryHost(options({ getLivePrefix: () => undefined }))({ prompt: "classify" });
    expect(recentCheapQueryFailures().length).toBe(before);
  });
});

const storeDirs: string[] = [];

afterEach(() => {
  while (storeDirs.length > 0) {
    const dir = storeDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

/** An auth.json in a fresh temp dir; omit `contents` for a store that is absent. */
function store(contents?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-auth-"));
  storeDirs.push(dir);
  const path = join(dir, "auth.json");
  if (contents !== undefined) writeFileSync(path, contents);
  return path;
}

describe("readAuthStore / readAuthMap", () => {
  it("reports an absent store as absent, not as a fault", () => {
    expect(readAuthStore(store())).toEqual({ health: "absent", auth: {} });
  });

  it("reports a readable store as ok and yields its credentials", () => {
    const path = store('{"xai":{"type":"api_key","key":"k"}}');
    expect(readAuthStore(path)).toEqual({
      health: "ok",
      auth: { xai: { type: "api_key", key: "k" } },
    });
  });

  it("reports an unparseable store as corrupt rather than empty", () => {
    expect(readAuthStore(store("{ not json"))).toEqual({ health: "corrupt", auth: {} });
  });

  it("reports a non-object store as corrupt", () => {
    expect(readAuthStore(store("[]")).health).toBe("corrupt");
    expect(readAuthStore(store("null")).health).toBe("corrupt");
  });

  it("keeps readAuthMap silent, so a corrupt store still reads as no credentials", () => {
    expect(readAuthMap(store("{ not json"))).toEqual({});
    expect(readAuthMap(store())).toEqual({});
  });
});
