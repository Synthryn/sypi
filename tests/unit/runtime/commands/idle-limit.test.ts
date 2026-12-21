import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { agentCommandEnvironment } from "../../../../packages/runtime/src/commands/command-env.ts";
import { runOwnedCommand } from "../../../../packages/runtime/src/commands/process-runner.ts";
import {
  idleOption,
  prefixed,
  setCommandWrap,
} from "../../../../packages/runtime/src/commands/command-wrap.ts";

const node = realpathSync(process.execPath);
const cwd = realpathSync(tmpdir());
const base = {
  executable: node,
  cwd,
  env: {},
  deadlineMs: 20_000,
  cleanupBudgetMs: 500,
  terminationGraceMs: 80,
  maxStdoutBytes: 4096,
  maxStderrBytes: 4096,
};

it("stops a command that goes silent, but not one that keeps writing", async () => {
  const silent = await runOwnedCommand({
    ...base,
    argv: ["-e", "console.log('hi'); setTimeout(() => {}, 60000)"],
    idleMs: 1000,
  });
  expect(silent.status).toBe("timed_out");
  expect(silent.reason).toBe("stopped: no output for 1 s");
  expect(silent.stdout.toString("utf8")).toBe("hi\n");

  const chatty = await runOwnedCommand({
    ...base,
    argv: [
      "-e",
      "let n = 0; const t = setInterval(() => { console.log(n++); if (n === 5) clearInterval(t); }, 400)",
    ],
    idleMs: 1000,
  });
  expect(chatty.status).toBe("exited");
  expect(chatty.exitCode).toBe(0);
});

it("starts commands behind the prefix, and refuses a prefix program that is missing", () => {
  expect(() => setCommandWrap({ prefix: ["no-such-program-sypi"] })).toThrow(/not found/u);
  setCommandWrap({ idleSeconds: 7, prefix: ["env", "A=1"] });
  const wrapped = prefixed({ executable: "/bin/echo", argv: ["x"] });
  expect(wrapped.executable).toMatch(/env$/u);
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
