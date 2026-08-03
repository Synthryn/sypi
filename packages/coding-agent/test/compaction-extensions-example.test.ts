/**
 * Verify the documentation example from extensions.md compiles and works.
 */

import { describe, expect, it } from "vitest";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionHandler,
  SessionBeforeCompactEvent,
  SessionBeforeCompactResult,
  SessionCompactEvent,
} from "../src/core/extensions/index.ts";

const exampleExtension = (pi: ExtensionAPI) => {
  pi.on("session_before_compact", async (event: SessionBeforeCompactEvent, ctx) => {
    // All these should be accessible on the event
    const { preparation, branchEntries } = event;
    // sessionManager, modelRegistry, and model come from ctx
    const { sessionManager, modelRegistry } = ctx;
    const { messagesToSummarize, turnPrefixMessages, tokensBefore, firstKeptEntryId, isSplitTurn } =
      preparation;

    // Verify types
    expect(Array.isArray(messagesToSummarize)).toBe(true);
    expect(Array.isArray(turnPrefixMessages)).toBe(true);
    expect(typeof isSplitTurn).toBe("boolean");
    expect(typeof tokensBefore).toBe("number");
    expect(typeof sessionManager.getEntries).toBe("function");
    expect(typeof modelRegistry.getApiKeyAndHeaders).toBe("function");
    expect(typeof firstKeptEntryId).toBe("string");
    expect(Array.isArray(branchEntries)).toBe(true);

    const summary = messagesToSummarize
      .filter((m) => m.role === "user")
      .map((m) => `- ${typeof m.content === "string" ? m.content.slice(0, 100) : "[complex]"}`)
      .join("\n");

    // Extensions return compaction content - SessionManager adds id/parentId
    return {
      compaction: {
        summary: `User requests:\n${summary}`,
        firstKeptEntryId,
        tokensBefore,
      },
    };
  });
};

const checkCompactEvent = (pi: ExtensionAPI) => {
  pi.on("session_compact", async (event: SessionCompactEvent) => {
    // These should all be accessible
    const entry = event.compactionEntry;
    const fromExtension = event.fromExtension;

    expect(entry.type).toBe("compaction");
    expect(typeof entry.summary).toBe("string");
    expect(typeof entry.tokensBefore).toBe("number");
    expect(typeof fromExtension).toBe("boolean");
  });
};

describe("Documentation example", () => {
  it("custom compaction example should type-check correctly", async () => {
    // Capture the registered handler so the assertions above actually run
    let registeredHandler:
      | ExtensionHandler<SessionBeforeCompactEvent, SessionBeforeCompactResult>
      | undefined;
    const fakePi = {
      on(
        event: "session_before_compact",
        handler: ExtensionHandler<SessionBeforeCompactEvent, SessionBeforeCompactResult>,
      ): void {
        registeredHandler = handler;
      },
    } as unknown as ExtensionAPI;

    exampleExtension(fakePi);
    expect(registeredHandler).toBeDefined();
    if (registeredHandler === undefined) {
      throw new Error("expected session_before_compact handler to be registered");
    }

    // Invoke the handler with a realistic event so its assertions run
    const event: SessionBeforeCompactEvent = {
      type: "session_before_compact",
      preparation: {
        firstKeptEntryId: "entry-2",
        messagesToSummarize: [
          { role: "user", content: "hello", timestamp: 1 },
          { role: "user", content: "second request", timestamp: 2 },
        ],
        turnPrefixMessages: [],
        isSplitTurn: false,
        tokensBefore: 123,
        fileOps: { read: new Set(), written: new Set(), edited: new Set() },
        settings: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
      },
      branchEntries: [
        {
          type: "message",
          id: "entry-1",
          parentId: null,
          timestamp: "2026-01-01T00:00:00.000Z",
          message: { role: "user", content: "earlier message", timestamp: 0 },
        },
      ],
      reason: "manual",
      willRetry: false,
      signal: new AbortController().signal,
    };
    const ctx = {
      sessionManager: { getEntries: () => [] },
      modelRegistry: { getApiKeyAndHeaders: () => ({}) },
    } as unknown as ExtensionContext;

    const result = await registeredHandler(event, ctx);
    expect(result).toEqual({
      compaction: {
        summary: "User requests:\n- hello\n- second request",
        firstKeptEntryId: "entry-2",
        tokensBefore: 123,
      },
    });
  });

  it("compact event should have correct fields", async () => {
    // Capture the registered handler so the assertions above actually run
    let registeredHandler: ExtensionHandler<SessionCompactEvent> | undefined;
    const fakePi = {
      on(event: "session_compact", handler: ExtensionHandler<SessionCompactEvent>): void {
        registeredHandler = handler;
      },
    } as unknown as ExtensionAPI;

    checkCompactEvent(fakePi);
    expect(registeredHandler).toBeDefined();
    if (registeredHandler === undefined) {
      throw new Error("expected session_compact handler to be registered");
    }

    const event: SessionCompactEvent = {
      type: "session_compact",
      compactionEntry: {
        type: "compaction",
        id: "entry-9",
        parentId: "entry-1",
        timestamp: "2026-01-01T00:00:00.000Z",
        summary: "User requests:\n- hello",
        firstKeptEntryId: "entry-2",
        tokensBefore: 123,
      },
      fromExtension: true,
      reason: "manual",
      willRetry: false,
    };

    const result = await registeredHandler(event, {} as unknown as ExtensionContext);
    expect(result).toBeUndefined();
  });
});
