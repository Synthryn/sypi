import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HudState } from "../src/core/tui/statusline/hud-render.ts";
import type * as StatuslineStateModule from "../src/core/tui/statusline/statusline-state.ts";
import type {
  ExtensionContext,
  ExtensionUIContext,
  TurnEndEvent,
} from "../src/core/extensions/types.ts";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new Error(`expected an element at index ${index}`);
  return value;
}

/** Drains the microtask queue until `predicate` holds, instead of a sleep —
 *  deterministic since it only waits on work already queued by settled
 *  deferreds, capped so a wrong assertion fails fast rather than hanging. */
async function flushUntil(predicate: () => boolean, maxTicks = 50): Promise<void> {
  for (let i = 0; i < maxTicks && !predicate(); i += 1) await Promise.resolve();
}

// buildState() is the one long-awaited call in both sessionStart() and
// refresh(); replacing it with a deferred-backed stub lets each test control
// exactly when a given call resolves, and in what order, without real I/O.
// vi.hoisted so this array exists before vi.mock's factory (hoisted above the
// imports below) can close over it.
const buildStateCalls = vi.hoisted((): Deferred<HudState>[] => []);
vi.mock("../src/core/tui/statusline/statusline-state.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof StatuslineStateModule>();
  return {
    ...actual,
    buildState: vi.fn<(...args: unknown[]) => Promise<HudState>>(async () => {
      const deferred = createDeferred<HudState>();
      buildStateCalls.push(deferred);
      return deferred.promise;
    }),
  };
});

import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";

function createContext(entriesRef: { current: unknown[] }): {
  context: ExtensionContext;
  setFooter: ReturnType<typeof vi.fn<ExtensionUIContext["setFooter"]>>;
} {
  const setFooter = vi.fn<ExtensionUIContext["setFooter"]>();
  const context = {
    mode: "tui",
    cwd: process.cwd(),
    model: { name: "test", id: "test", provider: "test" },
    activeProfileName: "personal",
    readScopedSettings: () => undefined,
    getContextUsage: () => undefined,
    sessionManager: { getEntries: () => entriesRef.current, getHeader: () => undefined },
    modelRegistry: { find: () => undefined, isUsingOAuth: () => false },
    ui: {
      readUsageSnapshot: async () => ({
        providers: [],
        warnAt: 75,
        criticalAt: 90,
        freshnessMs: 60_000,
      }),
      setFooter,
      setWorkingIndicator: vi.fn<ExtensionUIContext["setWorkingIndicator"]>(),
      setWorkingMessage: vi.fn<ExtensionUIContext["setWorkingMessage"]>(),
      notify: vi.fn<ExtensionUIContext["notify"]>(),
      theme: { fg: (_color: string, text: string) => text },
    },
  } as unknown as ExtensionContext;
  return { context, setFooter };
}

/** Renders the footer registered via setFooter and returns its joined text,
 *  the only way to observe the controller's private `state` from outside. */
function renderFooter(
  setFooter: ReturnType<typeof vi.fn<ExtensionUIContext["setFooter"]>>,
): string {
  const factory = setFooter.mock.calls[0]?.[0];
  if (factory === undefined) throw new Error("setFooter was never called");
  const footer = factory(
    { requestRender: () => {} } as never,
    { fg: (_color: string, text: string) => text } as never,
    { getExtensionStatuses: () => new Map() } as never,
  );
  return footer.render(120).join("\n");
}

beforeEach(() => {
  buildStateCalls.length = 0;
});

describe("statusline controller: overlapping async builds", () => {
  it("drops a stale sessionStart build instead of clobbering the newer session's state and timer", async () => {
    vi.useFakeTimers();
    try {
      const hooks = createStatuslineLiveHooks({
        exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
      });
      const { context, setFooter } = createContext({ current: [] });
      const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

      const firstStart = hooks.sessionStart({ type: "session_start", reason: "new" }, context);
      await flushUntil(() => buildStateCalls.length >= 1);
      const secondStart = hooks.sessionStart({ type: "session_start", reason: "new" }, context);
      await flushUntil(() => buildStateCalls.length >= 2);

      // The newer (second) call resolves first; the older (first) call, now
      // stale, resolves after it — exactly the "older build resolving last"
      // interleaving the bug describes.
      at(buildStateCalls, 1).resolve({ modelName: "second-session", profile: "p", usage: [] });
      await secondStart;
      at(buildStateCalls, 0).resolve({ modelName: "first-session-stale", profile: "p", usage: [] });
      await firstStart;

      const rendered = renderFooter(setFooter);
      expect(rendered).toContain("second-session");
      expect(rendered).not.toContain("first-session-stale");
      // Only the (newer, non-stale) second build may arm the interval; the
      // stale first build's post-await tail must be a no-op.
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-derives tps/subagentTps on a refresh() commit instead of regressing a tick's fresher write", async () => {
    vi.useFakeTimers();
    try {
      const hooks = createStatuslineLiveHooks({
        exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
      });
      const entriesRef = { current: [] as unknown[] };
      const { context, setFooter } = createContext(entriesRef);

      const start = hooks.sessionStart({ type: "session_start", reason: "new" }, context);
      await flushUntil(() => buildStateCalls.length >= 1);
      at(buildStateCalls, 0).resolve({ modelName: "m", profile: "p", usage: [] });
      await start;

      // turnEnd() drives refresh(); its buildState() call is left pending so
      // it stays "in flight" while a tick fires underneath it.
      const turnEndPromise = hooks.turnEnd(
        { type: "turn_end" } as unknown as TurnEndEvent,
        context,
      );
      await flushUntil(() => buildStateCalls.length >= 2);

      // A subagent heartbeat lands while refresh()'s build is in flight.
      entriesRef.current = [
        {
          type: "custom",
          customType: "sypi.subagents.usage",
          data: { at: Date.now(), active: 2, tokensLast10s: 100 },
        },
      ];
      // The 1s tick fires and picks up the fresh heartbeat synchronously.
      await vi.advanceTimersByTimeAsync(1_000);

      // refresh()'s stale-relative-to-the-heartbeat build resolves now, with
      // no subagentTps of its own baked in.
      at(buildStateCalls, 1).resolve({ modelName: "refreshed", profile: "p", usage: [] });
      await turnEndPromise;

      const rendered = renderFooter(setFooter);
      expect(rendered).toContain("refreshed");
      // subagentTps (10 = 100 tokens / 10s window) must survive the commit —
      // formatTokens(10) renders as "(+10".
      expect(rendered).toContain("(+10");
    } finally {
      vi.useRealTimers();
    }
  });
});
