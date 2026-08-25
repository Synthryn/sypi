import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupActiveHarnesses, createHarness } from "../../../../test/harness.ts";
import sypiRtk, { execWithRtkFallback, resetRtkProbe, transformCommand } from "./index.js";

// Every harness owns a temp state root and mutates process env; drop them all
// after each test so no run leaves residue (the optional-packages config has
// no global setup teardown).
afterEach(() => {
  cleanupActiveHarnesses();
});

function bypassLogPath(home: string): string {
  return join(home, "logs", "rtk-bypass.log");
}

function rtkSettings(binary?: string, bypassPrefix?: string): Record<string, unknown> {
  return {
    ...(binary === undefined ? {} : { binary }),
    ...(bypassPrefix === undefined ? {} : { bypassPrefix }),
  };
}

describe("sypi-rtk", () => {
  // Default to rtk installed so the proxy path is deterministic regardless of
  // whether the test machine actually has rtk; missing-binary tests override.
  beforeEach(() => {
    resetRtkProbe(() => true);
  });

  it("rewrites bash tool calls through rtk without blocking", async () => {
    const h = createHarness();
    await h.load(sypiRtk);

    const input = { command: "git status" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });

    expect(blocked).toBeUndefined();
    expect(input.command).toBe("rtk git status");
  });

  it("strips a NORTK bypass, runs raw, and logs it", async () => {
    const h = createHarness();
    await h.load(sypiRtk);

    const input = { command: "NORTK git push" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "t2", input });

    expect(blocked).toBeUndefined();
    expect(input.command).toBe("git push");
    const log = bypassLogPath(h.home);
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("git push");
  });

  it("leaves compound shell commands unchanged", async () => {
    const h = createHarness();
    await h.load(sypiRtk);

    const input = { command: "git status | head" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t3", input });

    expect(input.command).toBe("git status | head");
  });

  it("ignores non-bash tools", async () => {
    const h = createHarness();
    await h.load(sypiRtk);

    const input = { command: "git status" };
    await h.emitToolCall({ toolName: "read", toolCallId: "t4", input });

    expect(input.command).toBe("git status");
  });

  it("returns rtk-wrapping operations for user_bash", async () => {
    const h = createHarness();
    await h.load(sypiRtk);

    const results = await h.emit("user_bash", {
      command: "git status",
      excludeFromContext: false,
      cwd: h.cwd,
    });

    expect(results).toHaveLength(1);
    const result = results[0] as { operations?: { exec?: unknown } } | undefined;
    expect(typeof result?.operations?.exec).toBe("function");
  });

  it("runs commands raw and notifies once when rtk is missing", async () => {
    const h = createHarness();
    resetRtkProbe(() => false); // synced-but-unprovisioned box: no rtk on PATH
    await h.load(sypiRtk);

    const first = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "m1", input: first });
    const second = { command: "ls -la" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "m2", input: second });

    // Raw, unrewritten — no rtk prefix, so the command still runs.
    expect(first.command).toBe("git status");
    expect(second.command).toBe("ls -la");

    // A single warning across both calls, not one per call.
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.level).toBe("warning");
    expect(h.notifications[0]?.message).toContain("rtk not found");
  });

  it("proxies and does not notify when rtk is present", async () => {
    const h = createHarness();
    await h.load(sypiRtk);

    const input = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "p1", input });

    expect(input.command).toBe("rtk git status");
    expect(h.notifications).toHaveLength(0);
  });

  it("uses host-resolved rtk settings for every tool call", async () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", { binary: "global-rtk" });
    await h.load(sypiRtk);

    const untrusted = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "trust-1", input: untrusted });
    expect(untrusted.command).toBe("global-rtk git status");

    // The host re-resolves the active profile + trusted project layer before
    // each handler; a new settings block must steer the very next call.
    h.scopedSettings.set("rtk", { binary: "project-rtk" });
    const trusted = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "trust-2", input: trusted });
    expect(trusted.command).toBe("project-rtk git status");
  });

  it("uses registration-time rtk settings for the presence probe", async () => {
    const h = createHarness();
    // Only the configured binary exists; the load probe must honor it, not
    // probe the default `rtk` and proxy through a missing one.
    resetRtkProbe((binary) => binary === "custom-rtk");
    h.scopedSettings.set("rtk", rtkSettings("custom-rtk"));
    await h.load(sypiRtk);

    const input = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "reg-1", input });

    expect(input.command).toBe("custom-rtk git status");
    expect(h.notifications).toHaveLength(0);
  });

  it("warns once when the registration-time binary is missing", async () => {
    const h = createHarness();
    resetRtkProbe(() => false);
    h.scopedSettings.set("rtk", rtkSettings("absent-rtk"));
    await h.load(sypiRtk);

    const first = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "reg-2", input: first });
    const second = { command: "ls -la" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "reg-3", input: second });

    expect(first.command).toBe("git status");
    expect(second.command).toBe("ls -la");
    expect(h.notifications).toHaveLength(1);
  });

  it("honors a handler-time bypass prefix after load", async () => {
    const h = createHarness();
    await h.load(sypiRtk);

    h.scopedSettings.set("rtk", rtkSettings(undefined, "HANDRAW"));
    const input = { command: "HANDRAW git push" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "reg-4", input });

    expect(input.command).toBe("git push");
    const log = bypassLogPath(h.home);
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("git push");
  });

  it("runs raw when handler-time settings point at a missing binary", async () => {
    const h = createHarness();
    // Default `rtk` is present at load; a handler-time override to a missing
    // binary re-probes (the cache keys on the binary name) and falls back raw.
    resetRtkProbe((binary) => binary === "rtk");
    await h.load(sypiRtk);
    h.scopedSettings.set("rtk", rtkSettings("ghost-rtk"));

    const input = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "reg-5", input });

    expect(input.command).toBe("git status");
    expect(h.notifications).toHaveLength(1);
  });
});

describe("transformCommand", () => {
  beforeEach(() => {
    resetRtkProbe(() => true);
  });

  it("wraps a plain command through rtk", () => {
    createHarness();
    expect(transformCommand("git status")).toBe("rtk git status");
  });

  it("strips and logs a NORTK bypass", () => {
    const h = createHarness();
    expect(transformCommand("NORTK git push")).toBe("git push");
    const log = bypassLogPath(h.home);
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("git push");
  });

  it("leaves compound shell commands unchanged", () => {
    createHarness();
    expect(transformCommand("git status | head")).toBe("git status | head");
  });

  it("uses a custom bypass prefix from scoped settings in place of NORTK", () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings(undefined, "SKIPRTK"));
    expect(transformCommand("SKIPRTK git push", h.ctx)).toBe("git push");
    const log = bypassLogPath(h.home);
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("git push");
    expect(transformCommand("git status", h.ctx)).toBe("rtk git status");
  });

  it("does not let the built-in NORTK bypass leak when a custom prefix is set", () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings(undefined, "SKIPRTK"));

    // NORTK is no longer the configured escape hatch: it must be proxied, not
    // run raw and unlogged.
    expect(transformCommand("NORTK git status", h.ctx)).toBe("rtk NORTK git status");
    expect(existsSync(bypassLogPath(h.home))).toBe(false);

    // A stale-NORTK pipeline still stays raw (rtk never wraps pipelines).
    expect(transformCommand("NORTK git status | head", h.ctx)).toBe("NORTK git status | head");

    // The configured prefix still bypasses and logs.
    expect(transformCommand("SKIPRTK git push", h.ctx)).toBe("git push");
    expect(readFileSync(bypassLogPath(h.home), "utf8")).toContain("git push");
  });

  it("uses a custom binary from scoped settings as the wrap prefix", () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings("rtkx"));
    expect(transformCommand("git status", h.ctx)).toBe("rtkx git status");
  });

  it("reads the settings block resolved for the current context", () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings("global-rtk"));
    expect(transformCommand("git status", h.ctx)).toBe("global-rtk git status");

    h.scopedSettings.set("rtk", rtkSettings("project-rtk", "PROJECTRAW"));
    expect(transformCommand("git status", h.ctx)).toBe("project-rtk git status");
    expect(transformCommand("PROJECTRAW git status", h.ctx)).toBe("git status");
  });

  it("reproduces today's NORTK/rtk behavior when settings omit rtk", () => {
    const h = createHarness();
    expect(transformCommand("git status")).toBe("rtk git status");
    expect(transformCommand("NORTK git push")).toBe("git push");
    const log = bypassLogPath(h.home);
    expect(readFileSync(log, "utf8")).toContain("git push");
  });

  it("returns the raw command when rtk is missing", () => {
    createHarness();
    resetRtkProbe(() => false);
    expect(transformCommand("git status")).toBe("git status");
  });

  it("still strips a bypass when rtk is missing so it stays runnable", () => {
    createHarness();
    resetRtkProbe(() => false);
    expect(transformCommand("NORTK git push")).toBe("git push");
  });

  it("respects the configured binary when probing for presence", () => {
    const h = createHarness();
    // Only the default `rtk` is installed; the settings point at a missing one.
    resetRtkProbe((binary) => binary === "rtk");
    h.scopedSettings.set("rtk", rtkSettings("rtkx"));
    expect(transformCommand("git status", h.ctx)).toBe("git status");
  });

  it("keeps the built-in NORTK bypass when settings provide only a binary", () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings("rtkx"));
    expect(transformCommand("NORTK git push", h.ctx)).toBe("git push");
    const log = bypassLogPath(h.home);
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("git push");
  });
});

// A scriptable stand-in for pi's local shell backend: records the commands it
// is asked to run and lets each test decide the exit code and streamed output.
type OnData = (data: Buffer) => void;
interface ExecOpts {
  onData: OnData;
  signal?: AbortSignal | undefined;
  timeout?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}
interface FakeLocal {
  exec: (command: string, cwd: string, options: ExecOpts) => Promise<{ exitCode: number | null }>;
  calls: string[];
}

function makeLocal(
  respond: (command: string, emit: (text: string) => void) => { exitCode: number | null },
): FakeLocal {
  const calls: string[] = [];
  return {
    calls,
    exec: (command, _cwd, options) => {
      calls.push(command);
      const emit = (text: string): void => {
        options.onData(Buffer.from(text, "utf8"));
      };
      return Promise.resolve(respond(command, emit));
    },
  };
}

describe("execWithRtkFallback", () => {
  beforeEach(() => {
    resetRtkProbe(() => true); // rtk present at init
  });

  it("re-execs raw, flips the cache, and warns once when rtk is deleted mid-session", async () => {
    const h = createHarness();
    const local = makeLocal((command, emit) => {
      if (command.startsWith("rtk ")) {
        emit("sh: 1: rtk: not found\n"); // rtk vanished after the probe
        return { exitCode: 127 };
      }
      emit("hi\n");
      return { exitCode: 0 };
    });
    const seen: string[] = [];
    const options: ExecOpts = {
      onData: (d) => {
        seen.push(d.toString("utf8"));
      },
    };

    const result = await execWithRtkFallback(local, "echo hi", h.cwd, options, h.ctx);

    expect(result.exitCode).toBe(0);
    // Wrapped attempt first, then the raw re-exec after the miss.
    expect(local.calls).toEqual(["rtk echo hi", "echo hi"]);
    expect(seen.join("")).toContain("hi");

    // A single warning, not one per attempt.
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.level).toBe("warning");
    expect(h.notifications[0]?.message).toContain("rtk not found");

    // Cache flipped: later commands (both hooks) now run raw without wrapping.
    expect(transformCommand("git status")).toBe("git status");
  });

  it("reads handler-time rtk settings for manual bash", async () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings("handler-rtk"));
    const local = makeLocal(() => ({ exitCode: 0 }));
    const options: ExecOpts = { onData: () => {} };

    await execWithRtkFallback(local, "echo hi", h.cwd, options, h.ctx);

    expect(local.calls).toEqual(["handler-rtk echo hi"]);
    expect(h.notifications).toHaveLength(0);
  });

  it("re-execs raw when the wrapped exec throws ENOENT", async () => {
    const h = createHarness();
    const calls: string[] = [];
    const local: FakeLocal = {
      calls,
      exec: (command, _cwd, options) => {
        calls.push(command);
        if (command.startsWith("rtk ")) {
          const err = new Error("spawn rtk ENOENT") as Error & { code?: string };
          err.code = "ENOENT";
          return Promise.reject(err);
        }
        options.onData(Buffer.from("ok\n", "utf8"));
        return Promise.resolve({ exitCode: 0 });
      },
    };
    const options: ExecOpts = { onData: () => {} };

    const result = await execWithRtkFallback(local, "echo ok", h.cwd, options, h.ctx);

    expect(result.exitCode).toBe(0);
    expect(calls).toEqual(["rtk echo ok", "echo ok"]);
    expect(h.notifications).toHaveLength(1);
  });

  it("does not fall back when a wrapped command legitimately exits 127", async () => {
    const h = createHarness();
    // rtk ran fine; the inner command was missing, so the message names the
    // inner command, not rtk. That must not be read as rtk being gone.
    const local = makeLocal((_command, emit) => {
      emit("sh: 1: boguscmd: not found\n");
      return { exitCode: 127 };
    });
    const options: ExecOpts = { onData: () => {} };

    const result = await execWithRtkFallback(local, "boguscmd", h.cwd, options, h.ctx);

    expect(result.exitCode).toBe(127);
    expect(local.calls).toEqual(["rtk boguscmd"]); // no raw re-exec
    expect(h.notifications).toHaveLength(0);
    expect(transformCommand("git status")).toBe("rtk git status"); // cache intact
  });

  it("streams a wrapped command's output live on success without a fallback", async () => {
    const h = createHarness();
    const local = makeLocal((_command, emit) => {
      emit("chunk1");
      emit("chunk2");
      return { exitCode: 0 };
    });
    const seen: string[] = [];
    const options: ExecOpts = {
      onData: (d) => {
        seen.push(d.toString("utf8"));
      },
    };

    const result = await execWithRtkFallback(local, "echo hi", h.cwd, options, h.ctx);

    expect(result.exitCode).toBe(0);
    expect(local.calls).toEqual(["rtk echo hi"]); // wrapped only
    expect(seen).toEqual(["chunk1", "chunk2"]); // forwarded live, not buffered
  });

  it("runs a compound command straight through with no fallback attempt", async () => {
    const h = createHarness();
    const local = makeLocal((_command, emit) => {
      emit("out\n");
      return { exitCode: 0 };
    });
    const options: ExecOpts = { onData: () => {} };

    await execWithRtkFallback(local, "git status | head", h.cwd, options, h.ctx);

    expect(local.calls).toEqual(["git status | head"]); // unwrapped, single exec
    expect(h.notifications).toHaveLength(0);
  });

  it("runs a NORTK bypass raw with no fallback attempt", async () => {
    const h = createHarness();
    const local = makeLocal(() => ({ exitCode: 0 }));
    const options: ExecOpts = { onData: () => {} };

    await execWithRtkFallback(local, "NORTK git push", h.cwd, options, h.ctx);

    expect(local.calls).toEqual(["git push"]); // stripped, run raw
    expect(h.notifications).toHaveLength(0);
  });

  it("re-execs raw with the handler-time binary after a mid-session miss", async () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings("handler-rtk"));
    const local = makeLocal((command, emit) => {
      if (command.startsWith("handler-rtk ")) {
        emit("sh: 1: handler-rtk: not found\n");
        return { exitCode: 127 };
      }
      emit("hi\n");
      return { exitCode: 0 };
    });
    const seen: string[] = [];
    const options: ExecOpts = {
      onData: (d) => {
        seen.push(d.toString("utf8"));
      },
    };

    const result = await execWithRtkFallback(local, "echo hi", h.cwd, options, h.ctx);

    expect(result.exitCode).toBe(0);
    expect(local.calls).toEqual(["handler-rtk echo hi", "echo hi"]);
    expect(seen.join("")).toContain("hi");
    expect(h.notifications).toHaveLength(1);
  });

  it("uses a handler-time bypass prefix raw with no fallback attempt", async () => {
    const h = createHarness();
    h.scopedSettings.set("rtk", rtkSettings(undefined, "HANDRAW"));
    const local = makeLocal(() => ({ exitCode: 0 }));
    const options: ExecOpts = { onData: () => {} };

    await execWithRtkFallback(local, "HANDRAW git push", h.cwd, options, h.ctx);

    expect(local.calls).toEqual(["git push"]); // stripped, run raw
    expect(h.notifications).toHaveLength(0);
  });
});
