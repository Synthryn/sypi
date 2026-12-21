import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearResumeRecord,
  watchTerminalStatus,
} from "../../../../../apps/sypi/src/features/terminal-status/index.ts";
import {
  childClear,
  escapeField,
  forMultiplexer,
  resumeClear,
  resumeRecord,
  statusRecord,
} from "../../../../../apps/sypi/src/features/terminal-status/osc.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import type { ClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";

type Fake = { activeSessionId: string; entities: Record<string, unknown> };

afterEach(() => vi.useRealTimers());

function rig(
  environment: { busyIndicator: boolean; programStatus: "auto" | "on" | "off" },
  env: Record<string, string> = {},
  extra: Partial<Parameters<typeof watchTerminalStatus>[0]> = {},
) {
  const client = createStore<Fake>({
    activeSessionId: "s",
    entities: {
      approvals: {},
      asks: {},
      activity: {},
      messages: {},
      toolCalls: {},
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
    ...extra,
  });
  const run = (status: string | undefined, more: Record<string, unknown> = {}) =>
    client.set((c) => ({
      ...c,
      entities: {
        ...c.entities,
        ...more,
        runs: status ? { r: { id: "r", sessionId: "s", status } } : {},
        sessions: {
          s: {
            messageIds: [] as string[],
            ...(more["sessions"] as { s?: object } | undefined)?.s,
            runIds: status ? ["r"] : [],
          },
        },
      },
    }));
  return { out, stop, run, config };
}

describe("terminal status", () => {
  it("writes nothing while both settings are off", () => {
    const t = rig({ busyIndicator: false, programStatus: "off" });
    t.run("running");
    t.run("done");
    expect(t.out).toEqual([]);
  });

  it("shows busy progress for the turn, refreshes it, and clears it when the turn ends", () => {
    vi.useFakeTimers();
    const t = rig({ busyIndicator: true, programStatus: "off" });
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
    const t = rig({ busyIndicator: false, programStatus: "on" });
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
    const t = rig({ busyIndicator: false, programStatus: "on" });
    t.config.set({
      environment: { busyIndicator: false, programStatus: "off" },
    } as unknown as SypiConfig);
    expect(t.out.at(-1)).toBe("\x1b]7501;state=clear\x1b\\");
    t.config.set({
      environment: { busyIndicator: false, programStatus: "on" },
    } as unknown as SypiConfig);
    t.stop();
    expect(t.out.at(-1)).toBe("\x1b]7501;state=clear\x1b\\");
  });

  it("wraps for tmux with doubled escapes", () => {
    expect(forMultiplexer("\x1b]9;4;3\x07", { TMUX: "1" })).toBe(
      "\x1bPtmux;\x1b\x1b]9;4;3\x07\x1b\\",
    );
  });

  it("reports by default only inside a terminal that reads it", () => {
    const plain = rig({ busyIndicator: false, programStatus: "auto" }, {});
    expect(plain.out).toEqual([]);
    const rex = rig({ busyIndicator: false, programStatus: "auto" }, { REX_BLOCK: "b1" });
    expect(rex.out).toEqual(["\x1b]7501;state=idle:app=sypi\x1b\\"]);
    const forced = rig({ busyIndicator: false, programStatus: "on" }, {});
    expect(forced.out).toHaveLength(1);
  });

  it("adds message, model and tokens, with values escaped", () => {
    const t = rig(
      { busyIndicator: false, programStatus: "on" },
      {},
      {
        model: () => "gpt:5=x",
      },
    );
    t.run("running", {
      activity: { s: { id: "s", intent: "fix a=b; then\x1b]0;evil\x07", todos: [] } },
    });
    expect(t.out.at(-1)).toBe(
      "\x1b]7501;state=working:app=sypi:msg=fix a%3Db%3B then%1B]0%3Bevil%07:model=gpt%3A5%3Dx\x1b\\",
    );
    expect(statusRecord({ state: "idle", tokens: 12.6 })).toContain(":tokens=13");
  });

  it("sends a record per live child with id and title, and clears it when it ends", () => {
    const children = createStore<readonly never[]>([]);
    const t = rig(
      { busyIndicator: false, programStatus: "on" },
      {},
      { children: children as never },
    );
    (children as unknown as { set(v: unknown): void }).set([
      {
        id: "c1",
        name: "Reviewer",
        state: "running",
        model: "m",
        intent: "read",
        usage: { inputTokens: 5, outputTokens: 2 },
      },
      { id: "c2", name: "Done", state: "completed", model: "m" },
    ]);
    expect(t.out.at(-1)).toBe(
      "\x1b]7501;state=working:app=sypi:id=c1:title=Reviewer:msg=read:model=m:tokens=7\x1b\\",
    );
    expect(t.out.filter((x) => x.includes("id=c2"))).toEqual([]);
    (children as unknown as { set(v: unknown): void }).set([]);
    expect(t.out.at(-1)).toBe(childClear("c1"));
  });

  it("escapes control bytes and separators", () => {
    expect(escapeField("a:b=c;d%\n")).toBe("a%3Ab%3Dc%3Bd%25%0A");
  });
});

const talk = (t: ReturnType<typeof rig>) =>
  t.run("done", {
    messages: { m: { id: "m", role: "user" } },
    sessions: { s: { runIds: ["r"], messageIds: ["m"] } },
  });

describe("resume record (OSC 7577)", () => {
  const written = (extraEnv: Record<string, string>) => {
    const t = rig({ busyIndicator: false, programStatus: "off" }, extraEnv, { cwd: "/w" });
    return t;
  };

  it("is silent without OSC7577_TOKEN", () => {
    const t = written({});
    talk(t);
    expect(t.out).toEqual([]);
  });

  it("carries the resume command once the person has written, and is not repeated", () => {
    const t = written({ OSC7577_TOKEN: "tok" });
    expect(t.out).toEqual([]);
    talk(t);
    talk(t);
    expect(t.out).toEqual([resumeRecord("tok", "s", "/w")]);
    expect(t.out[0]).toBe("\x1b]7577;token=tok:app=sypi:cmd=sypi --resume s:cwd=/w\x1b\\");
  });

  it("is kept when the client stops (a crash) and cleared only by a deliberate quit", () => {
    const t = written({ OSC7577_TOKEN: "tok" });
    talk(t);
    t.stop();
    expect(t.out.some((x) => x.includes("clear=1"))).toBe(false);
    const quit: string[] = [];
    clearResumeRecord((x) => quit.push(x), { OSC7577_TOKEN: "tok" });
    expect(quit).toEqual([resumeClear("tok")]);
    expect(quit[0]).toBe("\x1b]7577;token=tok:clear=1\x1b\\");
    clearResumeRecord((x) => quit.push(x), {});
    expect(quit).toHaveLength(1);
  });
});
