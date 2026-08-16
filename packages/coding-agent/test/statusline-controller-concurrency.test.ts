import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HudState } from "../src/core/tui/statusline/hud-render.ts";
import type * as StatuslineStateModule from "../src/core/tui/statusline/statusline-state.ts";
import type {
  ExtensionContext,
  ExtensionUIContext,
  TurnEndEvent,
} from "../src/core/extensions/types.ts";
import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";
import {
  clearDiffCache,
  clearGitStatusCache,
} from "../src/core/tui/statusline/statusline-state.ts";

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

function createContext(
  entriesRef: { current: unknown[] },
  settingsRef: { current: unknown } = { current: undefined },
): {
  context: ExtensionContext;
  setFooter: ReturnType<typeof vi.fn<ExtensionUIContext["setFooter"]>>;
} {
  const setFooter = vi.fn<ExtensionUIContext["setFooter"]>();
  const context = {
    mode: "tui",
    cwd: process.cwd(),
    model: { name: "test", id: "test", provider: "test" },
    activeProfileName: "personal",
    readScopedSettings: () => settingsRef.current,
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
  return mountFooter(setFooter).text();
}

/** The footer the host would keep: its text plus a count of the repaints the
 *  controller asked for, which is how a state commit is observed from outside. */
function mountFooter(setFooter: ReturnType<typeof vi.fn<ExtensionUIContext["setFooter"]>>): {
  text: () => string;
  commits: () => number;
} {
  const factory = setFooter.mock.calls[0]?.[0];
  if (factory === undefined) throw new Error("setFooter was never called");
  let commits = 0;
  const footer = factory(
    {
      requestRender: () => {
        commits += 1;
      },
    } as never,
    { fg: (_color: string, text: string) => text } as never,
    { getExtensionStatuses: () => new Map() } as never,
  );
  return { text: () => footer.render(120).join("\n"), commits: () => commits };
}

beforeEach(() => {
  buildStateCalls.length = 0;
  // The git probes are cached per cwd for their TTL, so an earlier test's
  // answer would otherwise stand in for the probe a later one drives.
  clearGitStatusCache();
  clearDiffCache();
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
      // the compact rate renders as "+10/s".
      expect(rendered).toContain("+10/s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a settings edit that lands while a refresh is in flight", async () => {
    const settingsRef = { current: undefined as unknown };
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setFooter } = createContext({ current: [] }, settingsRef);

    const start = hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    await flushUntil(() => buildStateCalls.length >= 1);
    at(buildStateCalls, 0).resolve({ modelName: "test-model", profile: "personal", usage: [] });
    await start;
    expect(renderFooter(setFooter)).toContain("personal");

    // turnEnd() drives refresh(); its build stays in flight, holding the
    // settings snapshot taken before the edit below.
    const turnEndPromise = hooks.turnEnd({ type: "turn_end" } as unknown as TurnEndEvent, context);
    await flushUntil(() => buildStateCalls.length >= 2);

    // The user saves an order that drops the profile chip.
    settingsRef.current = { order: ["model"] };
    hooks.refreshSettings?.();
    expect(renderFooter(setFooter)).not.toContain("personal");

    at(buildStateCalls, 1).resolve({ modelName: "test-model", profile: "personal", usage: [] });
    await turnEndPromise;

    const rendered = renderFooter(setFooter);
    expect(rendered).toContain("test-model");
    expect(rendered).not.toContain("personal");
  });

  it("keeps a thinking-level change that lands while a refresh is in flight", async () => {
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setFooter } = createContext({ current: [] });

    const start = hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    await flushUntil(() => buildStateCalls.length >= 1);
    at(buildStateCalls, 0).resolve({ modelName: "test-model", profile: "p", usage: [] });
    await start;

    const turnEndPromise = hooks.turnEnd({ type: "turn_end" } as unknown as TurnEndEvent, context);
    await flushUntil(() => buildStateCalls.length >= 2);

    // The handler is synchronous; the hook type allows a promise, hence `void`.
    void hooks.thinkingLevelSelect?.(
      { type: "thinking_level_select", level: "high", previousLevel: "off" },
      context,
    );
    expect(renderFooter(setFooter)).toContain("high");

    // The in-flight build carries the level as it was before the change.
    at(buildStateCalls, 1).resolve({ modelName: "test-model", profile: "p", usage: [] });
    await turnEndPromise;
    expect(renderFooter(setFooter)).toContain("high");
  });

  it("does not let the deferred git fill roll a newer refresh back to its probe's values", async () => {
    const execCalls: Deferred<{
      stdout: string;
      stderr: string;
      code: number;
      killed: boolean;
    }>[] = [];
    const hooks = createStatuslineLiveHooks({
      exec: async () => {
        const deferred = createDeferred<{
          stdout: string;
          stderr: string;
          code: number;
          killed: boolean;
        }>();
        execCalls.push(deferred);
        return deferred.promise;
      },
    });
    const { context, setFooter } = createContext({ current: [] });

    const start = hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    await flushUntil(() => buildStateCalls.length >= 1);
    at(buildStateCalls, 0).resolve({ modelName: "m", profile: "p", usage: [] });
    await start;
    const footer = mountFooter(setFooter);
    // The deferred fill is now parked on the first git probe.
    await flushUntil(() => execCalls.length >= 1);

    // A full refresh lands with a fresher branch while that probe is pending.
    const turnEndPromise = hooks.turnEnd({ type: "turn_end" } as unknown as TurnEndEvent, context);
    await flushUntil(() => buildStateCalls.length >= 2);
    at(buildStateCalls, 1).resolve({ modelName: "m", profile: "p", usage: [], branch: "renamed" });
    await turnEndPromise;
    expect(footer.text()).toContain("renamed");

    // Only now does the deferred probe answer, with the branch as it was.
    const committed = footer.commits();
    at(execCalls, 0).resolve({ stdout: "stale-branch\n", stderr: "", code: 0, killed: false });
    await flushUntil(() => execCalls.length >= 2);
    at(execCalls, 1).resolve({ stdout: "0\n", stderr: "", code: 0, killed: false });
    await flushUntil(() => execCalls.length >= 3);
    at(execCalls, 2).resolve({ stdout: "", stderr: "", code: 1, killed: false });
    // Waits out the commit the stale fill would make (a repaint request).
    await flushUntil(() => footer.commits() > committed);

    const rendered = footer.text();
    expect(rendered).toContain("renamed");
    expect(rendered).not.toContain("stale-branch");
  });
});
