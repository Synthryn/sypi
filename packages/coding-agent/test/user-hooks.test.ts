import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  executeUserHook,
  readUserHooks,
  UserHookDispatcher,
  type UserHook,
  type UserHookExecutor,
  type UserHookEvent,
} from "../src/core/user-hooks.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function profile(body: unknown): { cwd: string; agentDir: string; projectTrusted: boolean } {
  const root = mkdtempSync(join(tmpdir(), "sypi-hooks-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  writeFileSync(join(agentDir, "profiles", "personal.json"), JSON.stringify(body));
  return { cwd: root, agentDir, projectTrusted: false };
}

describe("user hooks", () => {
  it("validates bounded event hooks and drops malformed entries", () => {
    const hooks = readUserHooks(
      profile({
        hooks: {
          tool_execution_start: [
            { command: "audit", args: ["--event"], gate: "blocking" },
            { command: "", gate: "blocking" },
            { command: "bad", args: [3] },
          ],
          unknown: [{ command: "ignored" }],
        },
      }),
    );
    expect(hooks.tool_execution_start).toEqual([
      { command: "audit", args: ["--event"], gate: "blocking" },
    ]);
    expect(hooks.session_start).toEqual([]);
  });

  it("ignores project override until project trust", () => {
    const options = profile({ hooks: { session_start: [{ command: "global" }] } });
    mkdirSync(join(options.cwd, ".sypi"));
    writeFileSync(
      join(options.cwd, ".sypi", "profile.json"),
      JSON.stringify({ hooks: { session_start: [{ command: "project" }] } }),
    );
    expect(readUserHooks(options).session_start[0]?.command).toBe("global");
    expect(readUserHooks({ ...options, projectTrusted: true }).session_start[0]?.command).toBe(
      "project",
    );
  });

  it("fails closed for blocking hooks and reports advisory failures", async () => {
    const execute = vi.fn<
      (hook: UserHook, execution: { event: UserHookEvent; cwd: string }) => Promise<void>
    >(async (hook) => {
      if (hook.command === "fail") throw new Error("broken");
    });
    const dispatcher = new UserHookDispatcher(
      () => ({
        tool_execution_start: [
          { command: "notice", args: [], gate: "advisory" },
          { command: "fail", args: [], gate: "advisory" },
        ],
        tool_execution_end: [],
        input: [],
        session_start: [],
        session_shutdown: [],
        agent_end: [],
        session_before_compact: [],
        session_compact: [],
      }),
      execute,
    );
    const reports: string[] = [];
    await dispatcher.dispatch("tool_execution_start", (failure) =>
      reports.push(failure.error.message),
    );
    expect(reports).toEqual(["broken"]);
    expect(execute).toHaveBeenCalledTimes(2);
    const blocking = new UserHookDispatcher(
      () => ({
        tool_execution_start: [{ command: "fail", args: [], gate: "blocking" }],
        tool_execution_end: [],
        input: [],
        session_start: [],
        session_shutdown: [],
        agent_end: [],
        session_before_compact: [],
        session_compact: [],
      }),
      execute,
    );
    await expect(blocking.dispatch("tool_execution_start", vi.fn())).rejects.toThrow("broken");
  });

  it("runs direct commands in the configured workspace with only hook event metadata", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-hook-exec-"));
    roots.push(root);
    const receipt = join(root, "receipt.json");
    vi.stubEnv("SYPI_TEST_HOOK_SECRET", "not-for-hooks");
    await executeUserHook(
      {
        command: process.execPath,
        args: [
          "-e",
          "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ cwd: process.cwd(), event: process.env.SYPI_HOOK_EVENT, secret: process.env.SYPI_TEST_HOOK_SECRET }))",
          receipt,
        ],
        gate: "blocking",
      },
      { event: "session_start", cwd: root },
    );
    expect(JSON.parse(readFileSync(receipt, "utf-8"))).toEqual({
      cwd: realpathSync(root),
      event: "session_start",
    });
  });

  it("passes event and workspace through dispatcher execution boundary", async () => {
    const execute = vi.fn<UserHookExecutor>(async () => {});
    const dispatcher = new UserHookDispatcher(
      () => ({
        tool_execution_start: [],
        tool_execution_end: [],
        input: [],
        session_start: [{ command: "audit", args: [], gate: "blocking" }],
        session_shutdown: [],
        agent_end: [],
        session_before_compact: [],
        session_compact: [],
      }),
      execute,
      () => "/workspace",
    );
    await dispatcher.dispatch("session_start", vi.fn());
    expect(execute).toHaveBeenCalledWith(
      { command: "audit", args: [], gate: "blocking" },
      { event: "session_start", cwd: "/workspace" },
    );
  });
});
