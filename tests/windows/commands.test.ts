import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandShell } from "../../packages/runtime/src/commands/command-platform.ts";
import { commandPieces } from "../../packages/runtime/src/commands/compound-command.ts";
import { runOwnedCommand } from "../../packages/runtime/src/commands/process-runner.ts";
import { passedCommandEnvironment } from "../../packages/runtime/src/sessions/command-policy.ts";
import { eventually } from "../helpers/eventually.ts";

/** `sleep` records itself and stays; `orphan` starts a sleeper and exits, leaving it parentless. */
const PROCESSES = `
const { spawn } = require("node:child_process");
const [role, folder] = process.argv.slice(2);
if (role === "sleep") {
  require("node:fs").writeFileSync(folder + "/" + process.pid + ".pid", "");
  setInterval(() => {}, 1000);
} else {
  spawn(process.execPath, [__filename, "sleep", folder], { detached: true, stdio: "ignore" }).unref();
}
`;

const forBash = (path: string) => `'${path.replaceAll("\\", "/")}'`;

const shell = () => {
  const found = commandShell();
  if ("why" in found) throw new Error(found.why);
  return found.path;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const sleepers = (folder: string) =>
  readdirSync(folder)
    .filter((name) => name.endsWith(".pid"))
    .map((name) => Number.parseInt(name, 10));
const bothRunning = async (folder: string) => {
  await eventually(() => expect(sleepers(folder).filter(alive)).toHaveLength(2));
  return sleepers(folder);
};

describe.skipIf(process.platform !== "win32")(
  "commands on Windows (needs Git bash and job objects; skipped elsewhere)",
  () => {
    let root = "";
    beforeAll(() => {
      root = realpathSync.native(mkdtempSync(join(tmpdir(), "sypi-commands-")));
      writeFileSync(join(root, "processes.cjs"), PROCESSES);
    });
    afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

    const input = (line: string, deadlineMs = 60_000, abortSignal?: AbortSignal) => ({
      executable: shell(),
      argv: ["-c", line],
      cwd: root,
      env: passedCommandEnvironment(),
      deadlineMs,
      maxStdoutBytes: 10_000,
      maxStderrBytes: 10_000,
      ...(abortSignal ? { abortSignal } : {}),
    });
    const node = forBash(process.execPath);
    /** A command that starts two more processes, one of whose parents has already exited. */
    const tree = (folder: string) => {
      const start = `${node} processes.cjs`;
      return `${start} orphan ${forBash(folder)}; ${start} sleep ${forBash(folder)}`;
    };
    const noneRunning = (pids: number[]) =>
      eventually(() => expect(pids.filter(alive)).toEqual([]));
    const scratch = () => mkdtempSync(join(root, "run-"));

    it("runs a command, shows its output and keeps exit codes", async () => {
      const ok = await runOwnedCommand(input("echo out; echo err >&2"));
      expect(ok).toMatchObject({ status: "exited", exitCode: 0 });
      expect(ok.stdout.toString()).toBe("out\n");
      expect(ok.stderr.toString()).toBe("err\n");
      expect(await runOwnedCommand(input("exit 7"))).toMatchObject({
        status: "exited",
        exitCode: 7,
      });
    });

    it.each([
      ["both sides of &", "echo one & wait; echo two", ["one", "two"]],
      ["a pipe", "echo piped | tr a-z A-Z", ["PIPED"]],
      ["arguments that look like paths", `${node} -p 'process.argv[1]' /c`, ["/c"]],
    ])("runs %s as the approval showed it", async (_, line, lines) => {
      expect(commandPieces(shell(), ["-c", line]).length).toBeGreaterThan(0);
      const result = await runOwnedCommand(input(line));
      expect(result.stdout.toString().trim().split("\n")).toEqual(lines);
    });

    it("ends everything a cancelled command started", async () => {
      const folder = scratch();
      const cancel = new AbortController();
      const running = runOwnedCommand(input(tree(folder), 60_000, cancel.signal));
      const pids = await bothRunning(folder);
      cancel.abort();
      expect(await running).toMatchObject({ status: "cancelled" });
      await noneRunning(pids);
    });

    it("ends everything a timed out command started", async () => {
      const folder = scratch();
      const running = runOwnedCommand(input(tree(folder), 20_000));
      const pids = await bothRunning(folder);
      expect(await running).toMatchObject({ status: "timed_out" });
      await noneRunning(pids);
    });

    it("leaves nothing behind when the runtime is killed hard", async () => {
      const folder = scratch();
      const runner = pathToFileURL(
        join(import.meta.dirname, "../../packages/runtime/src/commands/process-runner.ts"),
      ).href;
      const script = `
        const { runOwnedCommand } = await import(${JSON.stringify(runner)});
        const { env, ...input } = ${JSON.stringify(input(tree(folder)))};
        await runOwnedCommand({ ...input, env });`;
      const runtime = spawn(process.execPath, ["--input-type=module", "-e", script], {
        stdio: "inherit",
      });
      const exited = once(runtime, "exit");
      const pids = await bothRunning(folder);
      runtime.kill("SIGKILL");
      await exited;
      await noneRunning(pids);
      expect(pids.filter(alive)).toEqual([]);
    });
  },
);
