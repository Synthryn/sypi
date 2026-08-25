import { setKeybindings } from "@synthryn/sypi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type * as SessionManagerModule from "../src/core/session-manager.ts";
import type { SessionInfo } from "../src/core/session-manager.ts";
import { SessionSelectorComponent } from "../src/modes/interactive/components/session-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const hoisted = vi.hoisted(() => ({
  hydrationSignals: [] as (AbortSignal | undefined)[],
}));

vi.mock("../src/core/session-manager.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof SessionManagerModule>();
  return {
    ...actual,
    // Never-resolving stand-in: hydration must be cancelled, not awaited out
    loadSessionSearchText: (_sessions: readonly SessionInfo[], signal?: AbortSignal) => {
      hoisted.hydrationSignals.push(signal);
      return new Promise<void>(() => {});
    },
  };
});

async function flushPromises(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function makeSession(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    path: overrides.path ?? `/tmp/${overrides.id}.jsonl`,
    id: overrides.id,
    cwd: overrides.cwd ?? "",
    name: overrides.name,
    created: overrides.created ?? new Date(0),
    modified: overrides.modified ?? new Date(0),
    messageCount: overrides.messageCount ?? 1,
    firstMessage: overrides.firstMessage ?? "hello",
  };
}

const CTRL_D = "\x04";

describe("session selector dispose", () => {
  const keybindings = new KeybindingsManager();

  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
    hoisted.hydrationSignals.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("aborts transcript hydration and clears status timeouts on selection", async () => {
    const session = makeSession({ id: "a" });
    const selector = new SessionSelectorComponent(
      async () => [session],
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
      session.path,
    );
    await flushPromises();

    // Trip a status message with an auto-hide timeout
    selector.getSessionList().handleInput(CTRL_D);
    expect(vi.getTimerCount()).toBe(1);

    const activeSignal = hoisted.hydrationSignals.at(-1);
    expect(activeSignal).toBeDefined();
    expect(activeSignal?.aborted).toBe(false);

    selector.getSessionList().handleInput("\r");

    expect(activeSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts transcript hydration on cancel", async () => {
    const session = makeSession({ id: "a" });
    const selector = new SessionSelectorComponent(
      async () => [session],
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const activeSignal = hoisted.hydrationSignals.at(-1);
    expect(activeSignal?.aborted).toBe(false);

    selector.getSessionList().handleInput("\x1b");

    expect(activeSignal?.aborted).toBe(true);
  });
});
