import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandShell } from "../../packages/runtime/src/commands/command-platform.ts";
import { jobHelper, setProcessJobs } from "../../packages/runtime/src/commands/windows-job.ts";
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
      // The first command below starts the helper cold: the log says where that time goes.
      setProcessJobs(
        jobHelper(undefined, {
          onStep: (step, ms) => process.stdout.write(`job helper: ${step} after ${ms} ms\n`),
        }),
      );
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
      ...(abortSignal ? { signal: abortSignal } : {}),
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
      // First, because it says why a command was not started.
      expect(ok.stderr.toString()).toBe("err\n");
      expect(ok).toMatchObject({ status: "exited", exitCode: 0 });
      expect(ok.stdout.toString()).toBe("out\n");
      expect(await runOwnedCommand(input("exit 7"))).toMatchObject({
        status: "exited",
        exitCode: 7,
      });
    });

    it.each([
      ["both sides of &", "echo one & wait; echo two", ["one", "two"]],
      ["a pipe", "echo piped | tr a-z A-Z", ["PIPED"]],
      ["arguments that look like paths", `${node} -p 'process.argv[1]' /c`, ["/c"]],
      ["double quotes", 'echo "a b"', ["a b"]],
      ["an escaped quote", String.raw`echo "a\"b"`, ['a"b']],
      ["a quote inside single quotes", `echo 'x"y'`, ['x"y']],
      ["a quoted separator", "echo';'x || echo 'no such;'", ["no such;"]],
      ["a trailing backslash", String.raw`echo 'a\'`, ["a\\"]],
      ["a star", "echo '*' \"?\"", ["* ?"]],
      ["two backslashes", String.raw`echo 'a\\b'`, [String.raw`a\\b`]],
      ["several lines", "echo one\necho 'two  three'", ["one", "two  three"]],
      [
        "a drive letter first",
        `${process.execPath.replaceAll("\\", "/").replaceAll(" ", "\\ ")} -p '"a b"'`,
        ["a b"],
      ],
      ["a long script", `echo ${"x".repeat(9_000)} | wc -c; echo 'end'`, ["9001", "end"]],
      [
        "a long script of several lines",
        `cat <<'EOF' | wc -c\n${'é$x"\\\n'.repeat(2_000)}EOF\necho "[$(env | grep -c SYPI_COMMAND)]"`,
        ["14000", "[0]"],
      ],
    ])("runs %s as the approval showed it", async (_, line, lines) => {
      expect(commandPieces(shell(), ["-c", line]).length).toBeGreaterThan(0);
      const result = await runOwnedCommand(input(line));
      expect(result.stdout.toString().trim().split("\n")).toEqual(lines);
    });

    it("never runs a git.exe that a project holds", () => {
      const project = scratch();
      copyFileSync(process.execPath, join(project, "git.exe"));
      const lookup = pathToFileURL(
        join(import.meta.dirname, "../../packages/protocol/src/program-lookup.ts"),
      ).href;
      const env = { ...process.env };
      delete env["NoDefaultCurrentDirectoryInExePath"];
      const version = (first: string) =>
        spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `${first}
            const { spawnSync } = await import("node:child_process");
            const cwd = ${JSON.stringify(project)};
            process.stdout.write(spawnSync("git", ["--version"], { cwd }).stdout);`,
          ],
          { env, encoding: "utf8" },
        ).stdout;
      // Without the setting the planted program runs: it is Node, so it answers `v22...`.
      expect(version("")).toMatch(/^v\d/u);
      expect(
        version(`(await import(${JSON.stringify(lookup)})).findProgramsOnPathOnly();`),
      ).toMatch(/^git version/u);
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
