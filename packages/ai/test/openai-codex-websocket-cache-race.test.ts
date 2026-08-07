import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireWebSocket,
  closeOpenAICodexWebSocketSessions,
  resetOpenAICodexWebSocketDebugStats,
} from "../src/api/openai-codex-responses.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  closeOpenAICodexWebSocketSessions();
  resetOpenAICodexWebSocketDebugStats();
});

/** A WebSocket whose `open` event fires only when the test calls `.open()`,
 *  so two concurrent connects can be held mid-flight at the same time —
 *  driving the race deterministically instead of racing real timers. */
class DeferredMockWebSocket {
  static instances: DeferredMockWebSocket[] = [];
  readyState = 0;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(_url: string, _protocols?: unknown) {
    DeferredMockWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  open(): void {
    this.readyState = 1;
    this.dispatch("open", {});
  }

  close(): void {
    this.readyState = 3;
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

describe("openai-codex websocket session cache concurrency", () => {
  it("dedupes two concurrent acquires for an empty session slot instead of racing to cache it", async () => {
    DeferredMockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", DeferredMockWebSocket);
    const headers = new Headers();

    const first = acquireWebSocket("wss://example.test/a", headers, "race-session");
    const second = acquireWebSocket("wss://example.test/a", headers, "race-session");

    // Reproduces the ticket's setup: both acquires must observe the cache
    // slot as empty and start dialing before either connect resolves.
    await vi.waitFor(() => expect(DeferredMockWebSocket.instances).toHaveLength(2));
    for (const instance of DeferredMockWebSocket.instances) instance.open();

    const [a, b] = await Promise.all([first, second]);

    // Both callers still get a live, working socket of their own...
    expect(a.socket).toBeDefined();
    expect(b.socket).toBeDefined();
    expect(a.socket).not.toBe(b.socket);
    // ...but before the fix both raced `websocketSessionCache.set()` for the
    // same sessionId (last write wins) and the loser's connection was
    // orphaned outside the cache. Now only one acquire may claim the entry.
    const owners = [a, b].filter((result) => result.entry !== undefined);
    expect(owners).toHaveLength(1);

    // The owner's connection stays reusable: releasing it with `keep` must
    // still be found by a later acquire for the same session.
    const owner = owners[0];
    if (!owner) throw new Error("expected exactly one owning acquire");
    owner.release({ keep: true });
    const third = await acquireWebSocket("wss://example.test/a", headers, "race-session");
    expect(third.reused).toBe(true);
    expect(third.socket).toBe(owner.socket);
    third.release();

    // The non-owner never touched the cache, so releasing it must be a
    // no-op against the session slot rather than evicting whatever it holds.
    const loser = [a, b].find((result) => result.entry === undefined);
    if (!loser) throw new Error("expected exactly one non-owning acquire");
    loser.release();
  });
});
