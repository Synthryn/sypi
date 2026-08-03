import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  resolveServerCommandArgs,
  runServerCommand,
  type SpawnServerCommand,
} from "../src/cli/server-command.ts";
import { main } from "../src/main.ts";

class TestChildProcess extends EventEmitter {
  override once(event: string, listener: (...args: unknown[]) => void): this {
    return super.once(event, listener);
  }
}

function childProcess(): TestChildProcess {
  return new TestChildProcess();
}

describe("server command", () => {
  it.each([
    [
      ["start", "--cwd", "/work"],
      ["spawn", "--cwd", "/work"],
    ],
    [
      ["attach", "instance-1"],
      ["rpc-stream", "instance-1"],
    ],
    [
      ["status", "instance-1"],
      ["status", "instance-1"],
    ],
    [
      ["stop", "instance-1"],
      ["stop", "instance-1"],
    ],
  ] as const)("maps %j onto existing server lifecycle command", (input, expected) => {
    expect(resolveServerCommandArgs(input)).toEqual(expected);
  });

  it("leaves unknown commands for manifest diagnostics", () => {
    expect(resolveServerCommandArgs(["wat"])).toBeUndefined();
  });

  it("streams attach through the existing server binary without credential changes", async () => {
    const child = childProcess();
    const priorCredential = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const spawnCommand = vi.fn<SpawnServerCommand>(() => child as unknown as ChildProcess);

    try {
      const result = runServerCommand(["attach", "instance-1"], spawnCommand);
      child.emit("exit", 0, null);

      await expect(result).resolves.toBe(0);
      expect(spawnCommand).toHaveBeenCalledWith("sypi-server", ["rpc-stream", "instance-1"], {
        stdio: "inherit",
      });
      expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    } finally {
      if (priorCredential === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = priorCredential;
    }
  });

  it("preserves server exit codes", async () => {
    const child = childProcess();
    const result = runServerCommand(["status", "missing"], () => child as unknown as ChildProcess);
    child.emit("exit", 7, null);
    await expect(result).resolves.toBe(7);
  });

  it("routes the manifest command before coding-session startup", async () => {
    const child = childProcess();
    const spawnCommand = vi.fn<SpawnServerCommand>(() => {
      queueMicrotask(() => child.emit("exit", 0, null));
      return child as unknown as ChildProcess;
    });
    const previousExitCode = process.exitCode;

    try {
      await main(["server", "start", "--cwd", "/work"], { spawnServerCommand: spawnCommand });
      expect(spawnCommand).toHaveBeenCalledWith("sypi-server", ["spawn", "--cwd", "/work"], {
        stdio: "inherit",
      });
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it("reports optional server installation remedy", async () => {
    const child = childProcess();
    const result = runServerCommand(["start"], () => child as unknown as ChildProcess);
    const error = Object.assign(new Error("spawn sypi-server ENOENT"), { code: "ENOENT" });
    child.emit("error", error);

    await expect(result).rejects.toThrow(
      "server commands require the optional @synthryn/sypi-server package; install it, then retry",
    );
  });
});
