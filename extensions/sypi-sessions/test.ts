import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Api, AssistantMessage, Model } from "@synthryn/sypi-ai/compat";
import type { SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@synthryn/sypi-coding-agent";
import { writeProfile } from "../../core/profile.ts";
import type { Harness } from "../../test/harness.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
  autoNameSession,
  buildHistoryRows,
  type CompleteFn,
  createHistoryPicker,
  formatSessionLabel,
  HISTORY_HINT,
  listSessions,
  pickCheapModel,
  registerAutoName,
  registerExitCommand,
  registerSessionsCommand,
  sanitizeSessionName,
  summarizeSessionFile,
} from "./index.ts";

/** Identity SelectListTheme so the board renders without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/**
 * A ctx whose `ui.custom` resolves a fixed board choice (the harness stub
 * always resolves `undefined`), so `/history`'s board dispatch is drivable
 * end-to-end. Mirrors `sypi-subagents/test.ts`'s `pickerCtx`.
 */
function boardCtx(h: Harness, path: string | undefined): ExtensionContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  return {
    ...base,
    ui: { ...ui, custom: async () => path },
  } as unknown as ExtensionContext;
}

interface Fixture {
  id: string;
  prompt: string;
  /** Modification time in epoch seconds — controls the newest-first ordering. */
  mtime: number;
}

/** Write a minimal but well-formed session JSONL file and stamp its mtime. */
function writeSession(dir: string, name: string, fx: Fixture): string {
  const path = join(dir, name);
  const ts = "2026-07-13T12:00:00.000Z";
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: fx.id, timestamp: ts, cwd: "/tmp/proj" }),
    JSON.stringify({
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: ts,
      message: { role: "user", content: fx.prompt },
    }),
    JSON.stringify({
      type: "message",
      id: "m2",
      parentId: "m1",
      timestamp: ts,
      message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
    }),
  ];
  writeFileSync(path, `${lines.join("\n")}\n`);
  utimesSync(path, fx.mtime, fx.mtime);
  return path;
}

describe("sypi-sessions", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sypi-sessions-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists sessions newest-first with parsed summaries", () => {
    writeSession(dir, "a.jsonl", { id: "sess-a", prompt: "older task", mtime: 1000 });
    writeSession(dir, "b.jsonl", { id: "sess-b", prompt: "newer task", mtime: 2000 });

    const sessions = listSessions(dir);

    expect(sessions.length).toBe(2);
    expect(sessions[0]?.id).toBe("sess-b");
    expect(sessions[1]?.id).toBe("sess-a");
    expect(sessions[0]?.title).toBe("newer task");
    expect(sessions[0]?.messageCount).toBe(2);
  });

  it("skips missing, empty, and corrupt files without throwing", () => {
    writeSession(dir, "good.jsonl", { id: "sess-good", prompt: "hi", mtime: 1000 });
    writeFileSync(join(dir, "empty.jsonl"), "");
    writeFileSync(join(dir, "corrupt.jsonl"), "not json\n{bad}\n");

    expect(summarizeSessionFile(join(dir, "missing.jsonl"))).toBeUndefined();
    expect(summarizeSessionFile(join(dir, "empty.jsonl"))).toBeUndefined();
    expect(summarizeSessionFile(join(dir, "corrupt.jsonl"))).toBeUndefined();

    const sessions = listSessions(dir);
    expect(sessions.length).toBe(1);
    expect(sessions[0]?.id).toBe("sess-good");
  });

  it("loads as an extension and registers /history without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
    expect(h.commands.has("history")).toBe(true);
  });

  it("no-ops headless with a notify instead of blocking", async () => {
    const h = createHarness();
    h.hasUI = false;
    const resumed: string[] = [];
    registerSessionsCommand(h.pi, {
      resume: async (_ctx, path) => {
        resumed.push(path);
        return true;
      },
    });

    await h.runCommand("history");

    expect(resumed.length).toBe(0);
    expect(h.notifications.length).toBe(1);
  });

  it("builds one board row per session, keyed on its path", () => {
    writeSession(dir, "a.jsonl", { id: "sess-a", prompt: "older task", mtime: 1000 });
    writeSession(dir, "b.jsonl", { id: "sess-b", prompt: "newer task", mtime: 2000 });
    const sessions = listSessions(dir);
    const newest = sessions[0];
    if (newest === undefined) throw new Error("fixture missing");

    const rows = buildHistoryRows(sessions);

    expect(rows).toHaveLength(2);
    expect(rows[0]?.value).toBe(newest.path);
    expect(rows[0]?.label).toBe(formatSessionLabel(newest));
  });

  it("createHistoryPicker: enter resolves the hovered row's path, esc resolves undefined", () => {
    const rows: SelectItem[] = [
      { value: "/a.jsonl", label: "row a" },
      { value: "/b.jsonl", label: "row b" },
    ];
    const results: Array<string | undefined> = [];
    const picker = createHistoryPicker(rows, FAKE_LIST_THEME, (r) => results.push(r));

    expect(picker.render(40).at(-1)).toBe(HISTORY_HINT);
    picker.handleInput?.("\r"); // enter → resolves the hovered (first) row
    picker.handleInput?.(""); // esc → resolves undefined

    expect(results).toEqual(["/a.jsonl", undefined]);
  });

  it("resumes the session chosen on the board (enter)", async () => {
    const h = createHarness();
    // Past sessions live beside the current session file (harness home).
    writeSession(h.home, "old.jsonl", { id: "sess-old", prompt: "old", mtime: 1000 });
    writeSession(h.home, "new.jsonl", { id: "sess-new", prompt: "new", mtime: 2000 });
    const resumed: string[] = [];
    registerSessionsCommand(h.pi, {
      resume: async (_ctx, path) => {
        resumed.push(path);
        return true;
      },
    });

    const older = listSessions(h.home)[1];
    if (older === undefined) throw new Error("fixture missing");
    const command = h.commands.get("history");
    if (command === undefined) throw new Error("history not registered");
    await command.handler("", boardCtx(h, older.path));

    expect(resumed).toEqual([older.path]);
  });

  it("dismisses without resuming on the board (esc)", async () => {
    const h = createHarness();
    writeSession(h.home, "s.jsonl", { id: "sess-1", prompt: "hello", mtime: 1000 });
    const resumed: string[] = [];
    registerSessionsCommand(h.pi, {
      resume: async (_ctx, path) => {
        resumed.push(path);
        return true;
      },
    });

    const command = h.commands.get("history");
    if (command === undefined) throw new Error("history not registered");
    await command.handler("", boardCtx(h, undefined));

    expect(resumed).toEqual([]);
  });

  it("degrades gracefully when no session switch is available", async () => {
    const h = createHarness();
    writeSession(h.home, "s.jsonl", { id: "sess-1", prompt: "hello", mtime: 1000 });
    await h.load(extension);

    const sessions = listSessions(h.home);
    const command = h.commands.get("history");
    if (command === undefined) throw new Error("history not registered");
    await command.handler("", boardCtx(h, sessions[0]?.path));

    const note = h.notifications.at(-1);
    expect(note?.message).toContain("resume manually");
    expect(note?.message).toContain("s.jsonl");
  });

  it("never touches the old ctx after switchSession replaces the session", async () => {
    const h = createHarness();
    writeSession(h.home, "s.jsonl", { id: "sess-1", prompt: "hello", mtime: 1000 });
    registerSessionsCommand(h.pi); // default resume seam — the real switchSession path
    const target = listSessions(h.home)[0];
    if (target === undefined) throw new Error("fixture missing");
    const command = h.commands.get("history");
    if (command === undefined) throw new Error("history not registered");

    let stale = false;
    const switched: string[] = [];
    const base = h.ctx as unknown as Record<string, unknown>;
    const raw = {
      ...base,
      ui: {
        ...(base["ui"] as Record<string, unknown>),
        custom: async (): Promise<string> => target.path,
      },
      switchSession: async (path: string): Promise<{ cancelled: boolean }> => {
        switched.push(path);
        stale = true; // the switch replaces the session — the old ctx dies here
        return { cancelled: false };
      },
    };
    // Mirror Pi's guard: once stale, ANY property access on the old ctx throws.
    const ctx = new Proxy(raw, {
      get: (t, prop, receiver): unknown => {
        if (stale)
          throw new Error("This extension ctx is stale after session replacement or reload.");
        return Reflect.get(t, prop, receiver);
      },
    }) as unknown as ExtensionContext;

    await expect(Promise.resolve(command.handler("", ctx))).resolves.toBeUndefined();
    expect(switched).toEqual([target.path]);
  });
});

describe("sypi-sessions /exit", () => {
  it("registers exit + history via the default export; /help is gone", async () => {
    const h = createHarness();
    await h.load(extension);
    expect(h.commands.has("exit")).toBe(true);
    expect(h.commands.has("history")).toBe(true);
    expect(h.commands.has("help")).toBe(false);
  });

  it("does not clash with any Pi built-in command name", () => {
    // Built-in names per dist/core/slash-commands.js — /exit is absent.
    const builtins = new Set([
      "settings",
      "model",
      "scoped-models",
      "export",
      "import",
      "share",
      "copy",
      "name",
      "session",
      "changelog",
      "hotkeys",
      "fork",
      "clone",
      "tree",
      "trust",
      "login",
      "logout",
      "new",
      "compact",
      "resume",
      "reload",
      "quit",
    ]);
    expect(builtins.has("exit")).toBe(false);
  });

  it("triggers the graceful quit path via ctx.shutdown()", async () => {
    const h = createHarness();
    registerExitCommand(h.pi);
    const command = h.commands.get("exit");
    if (command === undefined) throw new Error("exit not registered");

    let shutdowns = 0;
    const spyCtx = {
      shutdown: (): void => {
        shutdowns++;
      },
    } as unknown as ExtensionCommandContext;
    await command.handler("", spyCtx);

    expect(shutdowns).toBe(1);
  });
});

// --- Auto session naming ---------------------------------------------------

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
  projectTrusted?: boolean;
}

/** A fake ExtensionContext exposing only the surface auto-naming reads. */
function fakeCtx(opts: CtxOptions): ExtensionContext {
  return {
    cwd: "/project",
    isProjectTrusted: (): boolean => opts.projectTrusted ?? false,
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
    expect(sanitizeSessionName('  "Fix Login Bug"\n')).toBe("Fix Login Bug");
    expect(sanitizeSessionName("Refactor\nthe   parser")).toBe("Refactor the parser");
    expect(sanitizeSessionName("x".repeat(80)).length).toBe(60);
  });

  it("honors sessions.nameMax from the profile and rejects a bad value", () => {
    createHarness();
    writeProfile({ name: "personal", sessions: { nameMax: 10 } });
    expect(sanitizeSessionName("x".repeat(80)).length).toBe(10);
    writeProfile({ name: "personal", sessions: { nameMax: -1 } });
    expect(sanitizeSessionName("x".repeat(80)).length).toBe(60);
  });

  it("honors project title limits only when trusted", () => {
    const h = createHarness();
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir);
    writeFileSync(join(dir, "profile.json"), JSON.stringify({ sessions: { nameMax: 10 } }));
    expect(sanitizeSessionName("x".repeat(80), h.cwd, false)).toHaveLength(60);
    expect(sanitizeSessionName("x".repeat(80), h.cwd, true)).toHaveLength(10);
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
