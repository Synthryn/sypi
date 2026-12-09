import { afterEach, describe, expect, it, vi } from "vitest";
import { watchTerminalStatus } from "../../../../../apps/sypi/src/features/terminal-status/index.ts";
import { forMultiplexer } from "../../../../../apps/sypi/src/features/terminal-status/osc.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import type { ClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";

type Fake = { activeSessionId: string; entities: Record<string, unknown> };

afterEach(() => vi.useRealTimers());

function rig(environment: { busyIndicator: boolean; programStatus: boolean }, env = {}) {
  const client = createStore<Fake>({
    activeSessionId: "s",
    entities: {
      approvals: {},
      asks: {},
      runs: {},
      sessions: { s: { runIds: [] as string[] } },
    },
  });
  const config = createStore({ environment } as unknown as SypiConfig);
  const out: string[] = [];
  const stop = watchTerminalStatus({
    client: client as unknown as ClientStore,
    config,
    write: (t) => out.push(t),
    env,
  });
  const run = (status: string | undefined, extra: Record<string, unknown> = {}) =>
    client.set((c) => ({
      ...c,
      entities: {
        ...c.entities,
        ...extra,
        runs: status ? { r: { id: "r", sessionId: "s", status } } : {},
        sessions: { s: { runIds: status ? ["r"] : [] } },
      },
    }));
  return { out, stop, run, config };
}

describe("terminal status", () => {
  it("writes nothing while both settings are off", () => {
    const t = rig({ busyIndicator: false, programStatus: false });
    t.run("running");
    t.run("done");
    expect(t.out).toEqual([]);
  });

  it("shows busy progress for the turn, refreshes it, and clears it when the turn ends", () => {
    vi.useFakeTimers();
    const t = rig({ busyIndicator: true, programStatus: false });
    t.run("running");
    expect(t.out).toEqual(["\x1b]9;4;3\x07"]);
    vi.advanceTimersByTime(10_000);
    expect(t.out).toHaveLength(2);
    t.run("done");
    expect(t.out.at(-1)).toBe("\x1b]9;4;0;\x07");
    vi.advanceTimersByTime(30_000);
    expect(t.out).toHaveLength(3);
  });

  it("reports each OSC 7501 state change once, blocked while an approval waits", () => {
    const t = rig({ busyIndicator: false, programStatus: true });
    t.run("running");
    t.run("running");
    t.run("running", { approvals: { a: { id: "a", sessionId: "s", status: "pending" } } });
    t.run("failed", { approvals: {} });
    expect(t.out).toEqual([
      "\x1b]7501;state=idle:app=sypi\x1b\\",
      "\x1b]7501;state=working:app=sypi\x1b\\",
      "\x1b]7501;state=blocked:kind=permission:app=sypi\x1b\\",
      "\x1b]7501;state=error:app=sypi\x1b\\",
    ]);
  });

  it("clears its record when the setting is turned off or the client stops", () => {
    const t = rig({ busyIndicator: false, programStatus: true });
    t.config.set({
      environment: { busyIndicator: false, programStatus: false },
    } as unknown as SypiConfig);
    expect(t.out.at(-1)).toBe("\x1b]7501;state=clear\x1b\\");
    t.config.set({
      environment: { busyIndicator: false, programStatus: true },
    } as unknown as SypiConfig);
    t.stop();
    expect(t.out.at(-1)).toBe("\x1b]7501;state=clear\x1b\\");
  });

  it("wraps for tmux with doubled escapes", () => {
    expect(forMultiplexer("\x1b]9;4;3\x07", { TMUX: "1" })).toBe(
      "\x1bPtmux;\x1b\x1b]9;4;3\x07\x1b\\",
    );
  });
});
