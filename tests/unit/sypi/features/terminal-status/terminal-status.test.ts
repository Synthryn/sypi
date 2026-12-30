import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import {
  resumeToken,
  resumeTokenEnv,
  takeResumeToken,
} from "../../../../../apps/sypi/src/features/terminal-status/resume-token.ts";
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

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const asking = (...answers: boolean[]) => {
  const ask = vi.fn<() => Promise<boolean>>(async () => answers.shift() ?? false);
  return { ask, support: createStore<{ ask: (() => Promise<boolean>) | undefined }>({ ask }) };
};

describe("terminal status", () => {
  it("writes nothing while both settings are off", () => {
    const t = rig({ busyIndicator: false, programStatus: "off" });
    t.run("running");
    t.run("done");
    expect(t.out).toEqual([]);
  });

  it("shows busy progress for the turn, refreshes it, and clears it when the turn ends", () => {
    vi.useFakeTimers();
    const t = rig({ busyIndicator: true, programStatus: "off" }, { TERM: "xterm-ghostty" });
    t.run("running");
    expect(t.out).toEqual(["\x1b]9;4;3\x07"]);
    vi.advanceTimersByTime(10_000);
    expect(t.out).toHaveLength(2);
    t.run("done");
    expect(t.out.at(-1)).toBe("\x1b]9;4;0\x07");
    vi.advanceTimersByTime(30_000);
    expect(t.out).toHaveLength(3);
  });

  it("pauses the progress while an approval waits and resumes it after", () => {
    const t = rig({ busyIndicator: true, programStatus: "off" }, { WT_SESSION: "1" });
    t.run("running");
    t.run("running", { approvals: { a: { id: "a", sessionId: "s", status: "pending" } } });
    t.run("running", { approvals: {} });
    expect(t.out).toEqual(["\x1b]9;4;3\x07", "\x1b]9;4;4;100\x07", "\x1b]9;4;3\x07"]);
  });

  it.each([
    ["Kitty, which may show a popup per update", { TERM: "xterm-kitty" }, 0],
    ["an unknown terminal", { TERM: "xterm-256color" }, 0],
    ["screen", { STY: "1", TERM_PROGRAM: "ghostty" }, 0],
    [
      "the last WezTerm release",
      { TERM_PROGRAM: "WezTerm", TERM_PROGRAM_VERSION: "20240203-110809-5046fc22" },
      0,
    ],
    [
      "a newer WezTerm",
      { TERM_PROGRAM: "WezTerm", TERM_PROGRAM_VERSION: "20250101-000000-abcdef01" },
      1,
    ],
    ["iTerm2", { TERM_PROGRAM: "iTerm.app" }, 1],
  ] as [string, Record<string, string>, number][])(
    "sends progress by terminal: %s",
    (_name, env, sent) => {
      const t = rig({ busyIndicator: true, programStatus: "off" }, env);
      t.run("running");
      expect(t.out).toHaveLength(sent);
    },
  );

  it("writes progress and status to tmux unwrapped", () => {
    const t = rig({ busyIndicator: true, programStatus: "on" }, { TMUX: "1" });
    t.run("running");
    expect(t.out).toContain("\x1b]9;4;3\x07");
    expect(t.out).toContain("\x1b]7501;state=working:app=sypi\x1b\\");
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

  it("writes the clears of a stop with the writer that does not queue", () => {
    const last: string[] = [];
    const t = rig(
      { busyIndicator: false, programStatus: "on" },
      {},
      { quitWrite: (text) => last.push(text) },
    );
    const live = t.out.length;
    t.stop();
    expect(last).toContain("\x1b]7501;state=clear\x1b\\");
    expect(t.out).toHaveLength(live);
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

  describe("on auto, in a terminal the environment does not name", () => {
    const auto = { busyIndicator: false, programStatus: "auto" } as const;
    it("reports from the moment the terminal says it reads status records", async () => {
      const { ask, support } = asking(true);
      const t = rig(auto, {}, { support });
      expect(t.out).toEqual([]);
      await settle();
      t.run("running");
      t.run("done");
      expect(t.out).toEqual([
        "\x1b]7501;state=idle:app=sypi\x1b\\",
        "\x1b]7501;state=working:app=sypi\x1b\\",
        "\x1b]7501;state=done:app=sypi\x1b\\",
      ]);
      expect(ask).toHaveBeenCalledTimes(1);
    });

    it("writes nothing, not even a clear, when the terminal does not answer", async () => {
      const t = rig(auto, {}, { support: asking().support });
      await settle();
      t.run("running");
      await settle();
      t.stop();
      expect(t.out).toEqual([]);
    });

    it("counts an answer that came after the first question gave up", async () => {
      const t = rig(auto, {}, { support: asking(false, true).support });
      await settle();
      t.run("running");
      await settle();
      expect(t.out).toEqual(["\x1b]7501;state=working:app=sypi\x1b\\"]);
    });

    it("asks once the app that can ask is running", async () => {
      const { ask, support } = asking(true);
      support.set({ ask: undefined });
      const t = rig(auto, {}, { support });
      support.set({ ask });
      await settle();
      expect(t.out).toEqual(["\x1b]7501;state=idle:app=sypi\x1b\\"]);
    });

    it("says nothing when the answer comes after the client stopped or the setting went off", async () => {
      const stopped = rig(auto, {}, { support: asking(true).support });
      stopped.stop();
      const off = rig(auto, {}, { support: asking(true).support });
      off.config.set({
        environment: { ...auto, programStatus: "off" },
      } as unknown as SypiConfig);
      await settle();
      expect([stopped.out, off.out]).toEqual([[], []]);
    });

    it.each(["on", "off"] as const)("does not ask when the setting is %s", (programStatus) => {
      const { ask, support } = asking(true);
      rig({ busyIndicator: false, programStatus }, {}, { support });
      expect(ask).not.toHaveBeenCalled();
    });
  });

  it("adds message, model and tokens, with the message as base64 of one clean line", () => {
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
    const msg = Buffer.from("fix a=b; then ]0;evil").toString("base64");
    expect(t.out.at(-1)).toBe(
      `\x1b]7501;state=working:app=sypi:msg=${msg}:model=gpt%3A5%3Dx\x1b\\`,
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
      "\x1b]7501;state=working:app=sypi:id=c1:title=UmV2aWV3ZXI=:msg=cmVhZA==:model=m:tokens=7\x1b\\",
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

const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");

/** What a terminal does with a record: checks the signature and decodes the fields. */
function accept(sequence: string, token: string) {
  const body = sequence.slice("\x1b]7577;".length, -2);
  const at = body.lastIndexOf(":mac=");
  const signedPart = body.slice(0, at);
  expect(body.slice(at + 5)).toBe(
    createHash("sha256").update(`${signedPart}:${token}`).digest("hex"),
  );
  const fields = Object.fromEntries(
    signedPart.split(":").map((f) => [f.slice(0, f.indexOf("=")), f.slice(f.indexOf("=") + 1)]),
  );
  return fields["clear"] === "1"
    ? { clear: true }
    : { argv: fields["argv"]?.split(",").map(decode), cwd: decode(fields["cwd"] ?? "") };
}

describe("resume record (OSC 7577)", () => {
  const written = (token?: string) =>
    rig({ busyIndicator: false, programStatus: "off" }, {}, { cwd: "/w", token });

  it("matches the signature of an independent implementation for the specification example", () => {
    expect(resumeClear("dummy-token-replace-me", 74877, 1795543200)).toBe(
      "\x1b]7577;pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93\x1b\\",
    );
  });

  it("is silent without a token", () => {
    const t = written();
    talk(t);
    expect(t.out).toEqual([]);
  });

  it("sends the resume command once the person has written, without the token", () => {
    const t = written("secret-token");
    expect(t.out).toEqual([]);
    talk(t);
    talk(t);
    expect(t.out).toHaveLength(1);
    expect(t.out[0]).not.toContain("secret-token");
    expect(accept(t.out[0] ?? "", "secret-token")).toEqual({
      argv: ["sypi", "--resume=s"],
      cwd: "/w",
    });
  });

  it("names the runtime that holds the session when it is not the default one", () => {
    const record = resumeRecord("t", "s", "/w", ["--connect", "/theirs"]);
    expect(accept(record, "t")).toEqual({
      argv: ["sypi", "--connect", "/theirs", "--resume=s"],
      cwd: "/w",
    });
  });

  it("clears instead of naming a folder the record cannot carry", () => {
    for (const cwd of ["/a\nb", `/${"x".repeat(2000)}`])
      expect(accept(resumeRecord("t", "s", cwd), "t")).toEqual({ clear: true });
  });

  it("is kept when the client stops (a crash) and cleared only by a deliberate quit", () => {
    const t = written("tok");
    talk(t);
    t.stop();
    expect(t.out).toHaveLength(1);
    const quit: string[] = [];
    clearResumeRecord((x) => quit.push(x), {}, "tok");
    expect(accept(quit[0] ?? "", "tok")).toEqual({ clear: true });
    expect(quit[0]).not.toContain("tok:");
    clearResumeRecord((x) => quit.push(x), {});
    expect(quit).toHaveLength(1);
  });

  it("takes the token out of the environment that child processes inherit", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, OSC7577_TOKEN: "secret-token" };
    takeResumeToken(env);
    const child = spawnSync(process.execPath, ["-p", "String(process.env.OSC7577_TOKEN)"], {
      env,
      encoding: "utf8",
    });
    expect(child.stdout.trim()).toBe("undefined");
    expect(resumeToken()).toBe("secret-token");
    expect(resumeTokenEnv()).toEqual({ OSC7577_TOKEN: "secret-token" });
  });
});
