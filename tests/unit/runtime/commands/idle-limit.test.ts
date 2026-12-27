import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { agentCommandEnvironment } from "../../../../packages/runtime/src/commands/command-env.ts";
import { runOwnedCommand } from "../../../../packages/runtime/src/commands/process-runner.ts";
import {
  idleOption,
  prefixed,
  setCommandWrap,
} from "../../../../packages/runtime/src/commands/command-wrap.ts";

const node = realpathSync(process.execPath);
const cwd = realpathSync(tmpdir());
// The limits beside the idle one are far past any test, so only the idle limit can end a command.
const base = {
  executable: node,
  cwd,
  env: {},
  idleMs: 1000,
  deadlineMs: 120_000,
  cleanupBudgetMs: 60_000,
  terminationGraceMs: 30_000,
  maxStdoutBytes: 4096,
  maxStderrBytes: 4096,
};

it("stops a command that goes silent", async () => {
  // The idle timer runs on the fake clock, so starting Node takes none of the silent second.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let wrote!: () => void;
    const output = new Promise<void>((resolve) => (wrote = resolve));
    const silent = runOwnedCommand({
      ...base,
      argv: ["-e", "console.log('hi'); setInterval(() => {}, 1000)"],
      onStdout: () => wrote(),
    });
    await output;
    vi.advanceTimersByTime(1000);
    vi.useRealTimers();
    const result = await silent;
    expect(result.status).toBe("timed_out");
    expect(result.reason).toBe("stopped: no output for 1 s");
    expect(result.stdout.toString("utf8")).toBe("hi\n");
  } finally {
    vi.useRealTimers();
  }
});

it("does not stop a command that keeps writing", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let wrote!: () => void;
    let send!: (text: string) => void;
    let end!: () => void;
    const chatty = runOwnedCommand({
      ...base,
      argv: ["-e", "process.stdin.on('data', () => console.log('line'))"],
      onStdin: (write, close) => {
        send = write;
        end = close;
      },
      onStdout: () => wrote(),
    });
    // Five gaps just short of the limit: far longer than it in all, never longer in one.
    for (let line = 0; line < 5; line++) {
      const output = new Promise<void>((resolve) => (wrote = resolve));
      send("go\n");
      await output;
      vi.advanceTimersByTime(999);
    }
    vi.useRealTimers();
    end();
    const result = await chatty;
    expect(result.status).toBe("exited");
    expect(result.exitCode).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("starts commands behind the prefix, and refuses a prefix program that is missing", () => {
  expect(() => setCommandWrap({ prefix: ["no-such-program-sypi"] })).toThrow(/not found/u);
  setCommandWrap({ idleSeconds: 7, prefix: ["env", "A=1"] });
  const wrapped = prefixed({ executable: "/bin/echo", argv: ["x"] });
  expect(wrapped.executable).toMatch(/env(?:\.exe)?$/iu);
  expect(wrapped.argv).toEqual(["A=1", "/bin/echo", "x"]);
  expect(idleOption(false)).toEqual({ idleMs: 7000 });
  expect(idleOption(true)).toEqual({});
  setCommandWrap({});
  expect(prefixed({ executable: "/bin/echo", argv: ["x"] })).toEqual({
    executable: "/bin/echo",
    argv: ["x"],
  });
  expect(idleOption(false)).toEqual({});
});

it("tells commands they run under SyPi", async () => {
  const env = await agentCommandEnvironment(undefined, cwd, undefined);
  expect(env["SYPI"]).toBe("1");
});
