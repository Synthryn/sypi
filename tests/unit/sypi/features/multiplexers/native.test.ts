import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { eventually } from "../../../../helpers/eventually.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { createSubagentSource } from "../../../../../apps/sypi/src/runtime/subagents.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { notificationsFeature } from "../../../../../apps/sypi/src/features/notifications/index.tsx";
import { agent, said } from "../subagents/harness.tsx";
import { createNative } from "../../../../../apps/sypi/src/features/multiplexers/native.ts";
import { createMux } from "../../../../../apps/sypi/src/features/multiplexers/service.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function tmuxDir() {
  const dir = mkdtempSync(join(tmpdir(), "sypi-fake-mux-"));
  dirs.push(dir);
  const log = join(dir, "calls.log");
  writeFileSync(
    join(dir, "tmux"),
    `#!/bin/bash\nprintf '%s\\n' "$(IFS='|'; echo "$*")" >> '${log}'\necho %9\n`,
  );
  chmodSync(join(dir, "tmux"), 0o755);
  const calls = (): string[] => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { dir, calls };
}

const TMUX = { TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%3" };
const rig = (values: Record<string, Record<string, unknown>> = {}) => {
  const f = tmuxDir();
  const config = createStore<SypiConfig>(
    testConfig({ multiplexers: { titles: "off" }, ...values }),
  );
  const mux = createMux({ config, env: () => ({ ...TMUX, PATH: `${f.dir}:/usr/bin:/bin` }) });
  return { ...f, config, mux };
};
const followed = (call: string | undefined): string => call?.split("|--|tail|-n|+1|-f|")[1] ?? "";

describe("a job's live output in a native pane", () => {
  const SESSION = "s1";
  function jobs(text: string) {
    const client = createClientStore({ schedule: () => () => undefined });
    client.push(
      { type: "session.opened", sessionId: SESSION, seq: 1, title: "Work" },
      {
        type: "job.updated",
        sessionId: SESSION,
        seq: 2,
        job: {
          id: "j1",
          callId: "c1",
          label: "pnpm run build",
          status: "running",
          startedAt: 0,
          endedAt: null,
          exitCode: null,
          signal: null,
          outputBytes: text.length,
          tail: text,
        },
      },
    );
    client.flush();
    client.switchSession(SESSION);
    const control = {
      jobOutput: (_id: string, offset: number, limit: number) =>
        Promise.resolve({
          ok: true as const,
          range: {
            offset,
            nextOffset: Math.min(text.length, offset + limit),
            end: text.length,
            text: text.slice(offset, offset + limit),
            done: false,
          },
        }),
    } as unknown as RuntimeControl;
    return { client, control };
  }

  it("opens a pane that follows a file mirroring the job's output", async () => {
    const { calls, config, mux } = rig();
    const { client, control } = jobs("compiling a\ncompiling b\n");
    const native = createNative({ config, mux, client, control, cwd: () => "/work" });
    const fallback = vi.fn<() => { ok: true }>(() => ({ ok: true }));
    expect(await native.open("jobs", "j1", "pnpm run build", fallback)).toEqual({ ok: true });
    expect(fallback).not.toHaveBeenCalled();
    expect(calls()[0]).toContain("split-window|-h|-l|50%|-t|%3|-c|/work");
    const file = followed(calls()[0]);
    await eventually(() => expect(readFileSync(file, "utf8")).toBe("compiling a\ncompiling b\n"));
    native.dispose();
  });

  it("off, or a multiplexer that is not there, runs the built-in viewer", async () => {
    const off = rig({ multiplexers: { jobs: "off" } });
    const fallback = vi.fn<() => { ok: true }>(() => ({ ok: true }));
    const { client, control } = jobs("x");
    void createNative({ config: off.config, mux: off.mux, client, control, cwd: () => "/w" }).open(
      "jobs",
      "j1",
      "t",
      fallback,
    );
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(off.calls()).toEqual([]);
    const refused = createStore<SypiConfig>(testConfig({ multiplexers: { jobs: "on" } }));
    const result = await createNative({
      config: refused,
      mux: createMux({ config: refused, env: () => ({ PATH: "/usr/bin" }) }),
      cwd: () => "/w",
    }).open("jobs", "j1", "t", fallback);
    expect(result).toMatchObject({ ok: false });
  });
});

describe("a child agent's transcript in a native pane", () => {
  it("mirrors what the child says and keeps following as it grows", async () => {
    const { calls, config, mux } = rig();
    const source = createSubagentSource();
    source.agents.set([agent({ transcript: [said("e1", "reading the diff")] })]);
    const native = createNative({ config, mux, source, cwd: () => "/work" });
    await native.open("agents", "run-1", "Reviewer", () => ({ ok: true }));
    const file = followed(calls()[0]);
    await eventually(() => expect(readFileSync(file, "utf8")).toContain("reading the diff"));
    source.agents.set([agent({ transcript: [said("e1", "reading the diff and tests")] })]);
    expect(readFileSync(file, "utf8")).toBe("\n── assistant ──\nreading the diff and tests");
    native.dispose();
  });
});

describe("notifications through the multiplexer", () => {
  function mount(values: Record<string, Record<string, unknown>> = {}) {
    const f = tmuxDir();
    vi.stubEnv("TMUX", TMUX.TMUX);
    vi.stubEnv("TMUX_PANE", TMUX.TMUX_PANE);
    vi.stubEnv("PATH", `${f.dir}:/usr/bin:/bin`);
    const config = createStore<SypiConfig>(
      testConfig({
        notifications: { channelTerminal: false, channelNative: false },
        multiplexers: { titles: "off" },
        ...values,
      }),
    );
    const client = createClientStore({ schedule: () => () => undefined });
    const stop = notificationsFeature.install({
      slots: createSlotRegistry(),
      client,
      app: createAppStore({
        themeId: config.get().theme.id,
        runtime: { profile: "p", workspace: "/w" },
      }),
      config,
      actions: createActionRegistry(),
    });
    const ask = (approvalId = "a1", seq = 2) => {
      client.push(
        { type: "session.opened", sessionId: "s1", seq: 1, title: "Work" },
        { type: "approval.requested", sessionId: "s1", seq, approvalId, prompt: "rm" },
      );
      client.flush();
    };
    return { ...f, config, ask, stop };
  }

  it("shows an approval request on tmux's message line, escaping its format characters", async () => {
    const { calls, ask, stop } = mount({
      notifications: {
        channelTerminal: false,
        channelNative: false,
        textApprovalTitle: "Approve #1 at 100%d",
        textApprovalBody: "needs you",
      },
    });
    ask();
    await eventually(() => expect(calls()).toHaveLength(1));
    expect(calls()[0]).toBe("display-message|-d|5000|Approve ##1 at 100%%d: needs you");
    stop();
  });

  it("off sends nothing to the multiplexer", async () => {
    const { calls, config, ask, stop } = mount({ multiplexers: { titles: "off", notices: "off" } });
    ask();
    // Delivery is deferred a turn and reads the settings then.
    await new Promise((resolve) => setImmediate(resolve));
    config.set(
      testConfig({
        multiplexers: { titles: "off" },
        notifications: {
          channelTerminal: false,
          channelNative: false,
          textApprovalTitle: "Second",
          textApprovalBody: "sent",
        },
      }),
    );
    ask("a2", 3);
    await eventually(() => expect(calls()).toEqual(["display-message|-d|5000|Second: sent"]));
    stop();
  });
});
