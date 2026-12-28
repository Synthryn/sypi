import { afterEach, describe, expect, it, vi } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import type { SytuiTerminalTitle } from "@synthryn/sytui";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import {
  multiplexersFeature,
  titleText,
} from "../../../../../apps/sypi/src/features/multiplexers/index.ts";
import { createMux } from "../../../../../apps/sypi/src/features/multiplexers/service.ts";
import type { Env } from "../../../../../apps/sypi/src/features/multiplexers/drivers.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

type Values = Record<string, Record<string, unknown>>;
const SEEN = { type: "session.opened", sessionId: "s1", seq: 1, title: "Fix login" } as const;
const RUN = { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" } as const;

afterEach(() => {
  vi.useRealTimers();
});

/** The feature outside any multiplexer (or inside tmux), recording every terminal title call. */
function mount(values: Values = {}, env: Env = { PATH: "/nonexistent" }) {
  const calls: (string | null)[] = [];
  const terminalTitle: SytuiTerminalTitle = (title) => {
    calls.push(title);
    return Promise.resolve({ set: true });
  };
  const store = createStore<SypiConfig>(testConfig(values));
  const client = createClientStore({ schedule: () => () => undefined });
  const stop = multiplexersFeature({
    mux: createMux({ config: store, env: () => env }),
    terminalTitle,
  }).install({
    slots: createSlotRegistry(),
    client,
    app: createAppStore({
      themeId: store.get().theme.id,
      runtime: { profile: "p", workspace: "/w" },
    }),
    config: store,
    actions: createActionRegistry(),
  });
  const run = () => {
    client.push(SEEN, RUN);
    client.flush();
    client.switchSession("s1");
  };
  return { calls, run, stop };
}

describe("terminal window title", () => {
  it("is left alone when turned off", async () => {
    const { calls, run, stop } = mount({ multiplexers: { terminalTitle: false } });
    run();
    stop();
    await Promise.resolve();
    expect(calls).toEqual([]);
  });

  it("names the window after the session and gives the old title back on stop", async () => {
    const { calls, run, stop } = mount({ multiplexers: { terminalTitle: true } });
    run();
    await eventually(() => expect(calls.at(-1)).toBe("running · Fix login"));
    stop();
    await eventually(() => expect(calls.at(-1)).toBeNull());
    expect(calls.filter((call) => call === null)).toHaveLength(1);
  });

  it("leaves the window to a multiplexer that takes the title", async () => {
    const { calls, run, stop } = mount(
      { multiplexers: { terminalTitle: true } },
      { TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%3", PATH: "/nonexistent" },
    );
    run();
    stop();
    await Promise.resolve();
    expect(calls).toEqual([]);
  });

  it("spins while the agent works, and holds still when motion is reduced", async () => {
    vi.useFakeTimers();
    const spinning = mount({ multiplexers: { terminalTitle: true, titleSpinner: true } });
    spinning.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(spinning.calls.at(-1)).toBe("⠋ running · Fix login");
    await vi.advanceTimersByTimeAsync(250);
    expect(spinning.calls.at(-1)).toBe("⠙ running · Fix login");
    spinning.stop();

    const still = mount({
      multiplexers: { terminalTitle: true, titleSpinner: true },
      progress: { reduceMotion: true },
    });
    still.run();
    await vi.advanceTimersByTimeAsync(1000);
    expect(still.calls.filter((call) => call?.includes("running"))).toEqual([
      "⠋ running · Fix login",
    ]);
    still.stop();
  });
});

describe("title text", () => {
  const uiState = (...events: UiEvent[]) => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.push(SEEN, ...events);
    client.flush();
    client.switchSession("s1");
    return client.get();
  };

  it("puts the state first and tells a question, a failure and an end apart", () => {
    const cfg = testConfig({ multiplexers: { titleFormat: "[{status}] {title}" } });
    const text = (...events: UiEvent[]) => titleText(cfg, uiState(...events), "/w/app");
    const run = { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" } as const;
    expect(text()).toBe("[ready] Fix login");
    expect(text(run)).toBe("[running] Fix login");
    expect(
      text(run, {
        type: "ask.requested",
        sessionId: "s1",
        seq: 3,
        askId: "q1",
        callId: "c",
        mode: "single",
        options: [],
        recommended: undefined,
        deadline: undefined,
        question: "?",
      }),
    ).toBe("[needs you] Fix login");
    expect(
      text(run, { type: "run.finished", sessionId: "s1", seq: 3, runId: "r1", status: "failed" }),
    ).toBe("[failed] Fix login");
    const unnamed = createClientStore({ schedule: () => () => undefined }).get();
    expect(titleText(testConfig({}), unnamed, "/w/app")).toBe("ready · app");
  });
});
