import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { writeProfile } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import jardopiRtk, { resetRtkProbe, transformCommand } from "./index.ts";

function bypassLogPath(home: string): string {
  return join(home, "jardopi", "logs", "rtk-bypass.log");
}

describe("jardopi-rtk", () => {
  // Default to rtk installed so the proxy path is deterministic regardless of
  // whether the test machine actually has rtk; missing-binary tests override.
  beforeEach(() => {
    resetRtkProbe(() => true);
  });

  it("rewrites bash tool calls through rtk without blocking", async () => {
    const h = createHarness();
    await h.load(jardopiRtk);

    const input = { command: "git status" };
    const blocked = await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });

    expect(blocked).toBeUndefined();
    expect(input.command).toBe("rtk git status");
  });

  it("strips a NORTK bypass, runs raw, and logs it", async () => {
    const h = createHarness();
    await h.load(jardopiRtk);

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
    await h.load(jardopiRtk);

    const input = { command: "git status | head" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t3", input });

    expect(input.command).toBe("git status | head");
  });

  it("ignores non-bash tools", async () => {
    const h = createHarness();
    await h.load(jardopiRtk);

    const input = { command: "git status" };
    await h.emitToolCall({ toolName: "read", toolCallId: "t4", input });

    expect(input.command).toBe("git status");
  });

  it("returns rtk-wrapping operations for user_bash", async () => {
    const h = createHarness();
    await h.load(jardopiRtk);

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
    await h.load(jardopiRtk);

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
    await h.load(jardopiRtk);

    const input = { command: "git status" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "p1", input });

    expect(input.command).toBe("rtk git status");
    expect(h.notifications).toHaveLength(0);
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

  it("uses a profile's custom bypass prefix in place of NORTK", () => {
    const h = createHarness();
    writeProfile({ name: "personal", rtk: { bypassPrefix: "SKIPRTK" } });
    expect(transformCommand("SKIPRTK git push")).toBe("git push");
    const log = bypassLogPath(h.home);
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("git push");
    expect(transformCommand("git status")).toBe("rtk git status");
  });

  it("does not let the built-in NORTK bypass leak when a custom prefix is set", () => {
    const h = createHarness();
    writeProfile({ name: "personal", rtk: { bypassPrefix: "SKIPRTK" } });

    // NORTK is no longer the configured escape hatch: it must be proxied, not
    // run raw and unlogged.
    expect(transformCommand("NORTK git status")).toBe("rtk NORTK git status");
    expect(existsSync(bypassLogPath(h.home))).toBe(false);

    // A stale-NORTK pipeline still stays raw (rtk never wraps pipelines).
    expect(transformCommand("NORTK git status | head")).toBe("NORTK git status | head");

    // The configured prefix still bypasses and logs.
    expect(transformCommand("SKIPRTK git push")).toBe("git push");
    expect(readFileSync(bypassLogPath(h.home), "utf8")).toContain("git push");
  });

  it("uses a profile's custom binary as the wrap prefix", () => {
    createHarness();
    writeProfile({ name: "personal", rtk: { binary: "rtkx" } });
    expect(transformCommand("git status")).toBe("rtkx git status");
  });

  it("reproduces today's NORTK/rtk behavior when rtk is omitted", () => {
    const h = createHarness();
    writeProfile({ name: "personal" });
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

  it("respects the rtk.binary override when probing for presence", () => {
    createHarness();
    // Only the default `rtk` is installed; the profile points at a missing one.
    resetRtkProbe((binary) => binary === "rtk");
    writeProfile({ name: "personal", rtk: { binary: "rtkx" } });
    expect(transformCommand("git status")).toBe("git status");
  });
});
