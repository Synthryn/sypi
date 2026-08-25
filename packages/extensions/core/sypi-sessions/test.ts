import { describe, expect, it } from "vitest";
import type { Api, AssistantMessage, Model } from "@synthryn/sypi-ai/compat";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import { createHarness } from "../../../../test/harness.ts";
import { DEFAULT_SESSIONS_CONFIG, readSessionsConfig } from "./config.ts";
import extension, {
  autoNameSession,
  type CompleteFn,
  pickCheapModel,
  registerAutoName,
  sanitizeSessionName,
} from "./index.ts";

// --- Config -----------------------------------------------------------------

/** A fake ctx exposing only the scoped-settings surface config reads. */
function settingsCtx(block: Record<string, unknown> | undefined): ExtensionContext {
  return {
    readScopedSettings: (): Readonly<Record<string, unknown>> | undefined => block,
  } as unknown as ExtensionContext;
}

describe("sypi-sessions config", () => {
  it("takes the default when the sessions block is absent", () => {
    expect(readSessionsConfig(settingsCtx(undefined))).toEqual(DEFAULT_SESSIONS_CONFIG);
    expect(readSessionsConfig(settingsCtx(undefined)).nameMax).toBe(60);
  });

  it("honors sessions.nameMax and rejects a bad value", () => {
    expect(readSessionsConfig(settingsCtx({ nameMax: 10 })).nameMax).toBe(10);
    expect(readSessionsConfig(settingsCtx({ nameMax: -1 })).nameMax).toBe(60);
    expect(readSessionsConfig(settingsCtx({ nameMax: 2.5 })).nameMax).toBe(60);
    expect(readSessionsConfig(settingsCtx({ nameMax: "10" })).nameMax).toBe(60);
  });
});

// --- Auto session naming ----------------------------------------------------

/** Build a full, minimal Model<Api> fixture. */
function fakeModel(provider: string, id: string, price: number): Model<Api> {
  return {
    id,
    name: id,
    api: "anthropic-messages",
    provider,
    baseUrl: "",
    reasoning: false,
    input: ["text"],
    cost: { input: price, output: price, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1000,
    maxTokens: 100,
  };
}

/** Build a full, minimal AssistantMessage carrying `text`. */
function assistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-haiku-4-5",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
  };
}

/** A single user-message branch entry, as `sessionManager.getBranch()` yields. */
function userBranch(prompt: string): unknown[] {
  return [{ type: "message", message: { role: "user", content: prompt } }];
}

interface CtxOptions {
  branch?: unknown[];
  available?: Model<Api>[];
  oauth?: (model: Model<Api>) => boolean;
  auth?: (model: Model<Api>) => Promise<unknown>;
  scopedSettings?: Record<string, unknown> | undefined;
}

/** A fake ExtensionContext exposing only the surface auto-naming reads. */
function fakeCtx(opts: CtxOptions): ExtensionContext {
  return {
    readScopedSettings: (): Readonly<Record<string, unknown>> | undefined => opts.scopedSettings,
    sessionManager: { getBranch: (): unknown[] => opts.branch ?? [] },
    modelRegistry: {
      getAvailable: (): Model<Api>[] => opts.available ?? [],
      isUsingOAuth: (model: Model<Api>): boolean => (opts.oauth ?? (() => true))(model),
      getApiKeyAndHeaders: (model: Model<Api>): Promise<unknown> =>
        (opts.auth ?? ((): Promise<unknown> => Promise.resolve({ ok: true, apiKey: "sk-test" })))(
          model,
        ),
    },
  } as unknown as ExtensionContext;
}

/** The host's stale-guard message, thrown by a replaced session's pi/ctx. */
const STALE_MESSAGE = "This extension ctx is stale after session replacement or reload.";

/** A fake pi recording setSessionName and capturing the turn_end handler.
 *  `invalidate` marks it stale as Pi does on session replacement. */
function recordingPi(initialName?: string): {
  pi: ExtensionAPI;
  names: string[];
  fireTurnEnd: (ctx: ExtensionContext) => void;
  invalidate: () => void;
} {
  const names: string[] = [];
  let current = initialName;
  let stale = false;
  const assertActive = (): void => {
    if (stale) throw new Error(STALE_MESSAGE);
  };
  let turnEnd: ((event: unknown, ctx: ExtensionContext) => void) | undefined;
  const pi = {
    getSessionName: (): string | undefined => {
      assertActive();
      return current;
    },
    setSessionName: (name: string): void => {
      assertActive();
      current = name;
      names.push(name);
    },
    on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => void): void => {
      if (event === "turn_end") turnEnd = handler;
    },
  } as unknown as ExtensionAPI;
  const fireTurnEnd = (ctx: ExtensionContext): void => {
    turnEnd?.({ type: "turn_end", turnIndex: 0 }, ctx);
  };
  return {
    pi,
    names,
    fireTurnEnd,
    invalidate: (): void => {
      stale = true;
    },
  };
}

/** Drain the microtask queue so a fire-and-forget promise settles. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("sypi-sessions auto-name", () => {
  it("sanitizeSessionName strips quotes/newlines and caps length", () => {
    expect(sanitizeSessionName('  "Fix Login Bug"\n', 60)).toBe("Fix Login Bug");
    expect(sanitizeSessionName("Refactor\nthe   parser", 60)).toBe("Refactor the parser");
    expect(sanitizeSessionName("x".repeat(80), 60).length).toBe(60);
  });

  it("sanitizeSessionName honors the resolved nameMax", () => {
    expect(sanitizeSessionName("x".repeat(80), 10).length).toBe(10);
    expect(sanitizeSessionName("x".repeat(80), DEFAULT_SESSIONS_CONFIG.nameMax).length).toBe(60);
  });

  it("pickCheapModel prefers OAuth Haiku, then OAuth Grok, then OpenRouter", () => {
    const haikuCheap = fakeModel("anthropic", "claude-haiku-4-5", 1);
    const haikuPricey = fakeModel("anthropic", "claude-haiku-4-5-hi", 3);
    const grok = fakeModel("xai", "grok-4-fast", 2);
    const openrouter = fakeModel("openrouter", "some/cheap", 5);

    // Haiku wins when on OAuth; the cheaper of two haikus is chosen.
    expect(
      pickCheapModel({
        getAvailable: () => [haikuPricey, haikuCheap, grok, openrouter],
        isUsingOAuth: () => true,
      })?.id,
    ).toBe("claude-haiku-4-5");

    // No OAuth haiku -> smallest OAuth grok.
    expect(
      pickCheapModel({
        getAvailable: () => [grok, openrouter],
        isUsingOAuth: (m) => m.provider === "xai",
      })?.id,
    ).toBe("grok-4-fast");

    // No OAuth at all -> cheapest OpenRouter.
    expect(
      pickCheapModel({
        getAvailable: () => [haikuCheap, openrouter],
        isUsingOAuth: () => false,
      })?.id,
    ).toBe("some/cheap");

    // Nothing reachable -> undefined.
    expect(pickCheapModel({ getAvailable: () => [], isUsingOAuth: () => false })).toBeUndefined();
  });

  it("names an unnamed session once with a sanitized title", async () => {
    const { pi, names } = recordingPi();
    let calls = 0;
    const complete: CompleteFn = (_model, _context, _options) => {
      calls++;
      return Promise.resolve(assistantMessage('  "Fix Login Bug" '));
    };
    const ctx = fakeCtx({
      branch: userBranch("please help me fix the login bug"),
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
    });

    await autoNameSession(pi, ctx, complete);

    expect(names).toEqual(["Fix Login Bug"]);
    expect(calls).toBe(1);
  });

  it("caps the set name at the resolved sessions.nameMax", async () => {
    const { pi, names } = recordingPi();
    const complete: CompleteFn = () => Promise.resolve(assistantMessage("long ".repeat(30)));
    const ctx = fakeCtx({
      branch: userBranch("do a thing"),
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
      scopedSettings: { nameMax: 10 },
    });

    await autoNameSession(pi, ctx, complete);

    // slice-to-nameMax then trim can end below the cap when a space sits at
    // the cut point — the cap is an upper bound, not a padding target.
    expect(names).toEqual(["long long"]);
    expect(names[0]?.length).toBe(9);
  });

  it("never renames a session the user already named", async () => {
    const { pi, names } = recordingPi("My Own Name");
    let calls = 0;
    const complete: CompleteFn = () => {
      calls++;
      return Promise.resolve(assistantMessage("Should Not Happen"));
    };
    const ctx = fakeCtx({
      branch: userBranch("do a thing"),
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
    });

    await autoNameSession(pi, ctx, complete);

    expect(names).toEqual([]);
    expect(calls).toBe(0);
  });

  it("does not throw or set a name when no cheap model is available", async () => {
    const { pi, names } = recordingPi();
    let calls = 0;
    const complete: CompleteFn = () => {
      calls++;
      return Promise.resolve(assistantMessage("nope"));
    };
    const ctx = fakeCtx({ branch: userBranch("hi"), available: [] });

    await expect(autoNameSession(pi, ctx, complete)).resolves.toBeUndefined();
    expect(names).toEqual([]);
    expect(calls).toBe(0);
  });

  it("does not throw or set a name when auth resolution fails", async () => {
    const { pi, names } = recordingPi();
    const complete: CompleteFn = () => Promise.resolve(assistantMessage("nope"));
    const ctx = fakeCtx({
      branch: userBranch("hi"),
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
      auth: () => Promise.resolve({ ok: false, error: "no auth" }),
    });

    await expect(autoNameSession(pi, ctx, complete)).resolves.toBeUndefined();
    expect(names).toEqual([]);
  });

  it("skips when there is no first user prompt yet", async () => {
    const { pi, names } = recordingPi();
    const complete: CompleteFn = () => Promise.resolve(assistantMessage("nope"));
    const ctx = fakeCtx({
      branch: [],
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
    });

    await autoNameSession(pi, ctx, complete);
    expect(names).toEqual([]);
  });

  it("fires at most once across turns via registerAutoName", async () => {
    const { pi, names, fireTurnEnd } = recordingPi();
    let calls = 0;
    const complete: CompleteFn = () => {
      calls++;
      return Promise.resolve(assistantMessage("Auto Named Session"));
    };
    registerAutoName(pi, { complete });
    const ctx = fakeCtx({
      branch: userBranch("start the task"),
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
    });

    fireTurnEnd(ctx);
    await flush();
    fireTurnEnd(ctx);
    await flush();

    expect(calls).toBe(1);
    expect(names).toEqual(["Auto Named Session"]);
  });

  it("bails silently when the session is replaced while the naming call is in flight", async () => {
    const { pi, names, invalidate } = recordingPi();
    const complete: CompleteFn = () => {
      // The replacement lands while the completion is in flight: the captured
      // pi is stale by the time the title comes back.
      invalidate();
      return Promise.resolve(assistantMessage("Too Late"));
    };
    const ctx = fakeCtx({
      branch: userBranch("do a thing"),
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
    });

    await expect(autoNameSession(pi, ctx, complete)).resolves.toBeUndefined();
    expect(names).toEqual([]);
  });

  it("still propagates a non-stale failure after the completion — no blanket swallow", async () => {
    let calls = 0;
    const pi = {
      getSessionName: (): string | undefined => {
        if (calls++ === 0) return undefined;
        throw new Error("registry exploded");
      },
      setSessionName: (): void => {},
    } as unknown as ExtensionAPI;
    const ctx = fakeCtx({
      branch: userBranch("do a thing"),
      available: [fakeModel("anthropic", "claude-haiku-4-5", 1)],
    });
    const complete: CompleteFn = () => Promise.resolve(assistantMessage("Title"));

    await expect(autoNameSession(pi, ctx, complete)).rejects.toThrow("registry exploded");
  });

  it("loads via the default export and wires a turn_end handler", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
    // turn_end wiring does not throw even though the harness ctx has no
    // modelRegistry — the fire-and-forget path swallows the failure.
    await expect(h.emit("turn_end", { type: "turn_end", turnIndex: 0 })).resolves.toBeDefined();
  });
});
