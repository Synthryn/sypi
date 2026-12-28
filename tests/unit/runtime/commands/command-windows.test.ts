import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  allowedProgram,
  commandShell,
  gitBashArguments,
  setCommandHost,
  windowsEnvironment,
} from "../../../../packages/runtime/src/commands/command-platform.ts";
import {
  commandPieces,
  resolveProgram,
  shellScript,
} from "../../../../packages/runtime/src/commands/compound-command.ts";
import { matchesArgvPrefix } from "../../../../packages/runtime/src/commands/command-deny.ts";
import { criticalCommandReason } from "../../../../packages/runtime/src/commands/critical-command.ts";
import { runOwnedCommand } from "../../../../packages/runtime/src/commands/process-runner.ts";
import { actionForCall } from "../../../../packages/runtime/src/sessions/command-result.ts";
import {
  jobHelper,
  setProcessJobs,
  type ProcessJobs,
} from "../../../../packages/runtime/src/commands/windows-job.ts";
import {
  canonicalExecutable,
  commandSafety,
  passedCommandEnvironment,
} from "../../../../packages/runtime/src/sessions/command-policy.ts";

const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const windows = (files: string[] = [GIT_BASH], registry?: string) =>
  setCommandHost({
    platform: "win32",
    env: { SystemRoot: "C:\\Windows", ProgramFiles: "C:\\Program Files", PATHEXT: ".EXE" },
    file: (path) => (files.includes(path) ? path : undefined),
    output: () => {
      if (registry === undefined) throw new Error("no key");
      return `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\GitForWindows\r\n    InstallPath    REG_SZ    ${registry}\r\n\r\n`;
    },
  });
const safety = (line: string) =>
  commandSafety({ executable: GIT_BASH, argv: ["-c", line], cwd: tmpdir() });
const folder = mkdtempSync(join(tmpdir(), "sypi-job-"));

beforeEach(() => windows());
afterEach(() => {
  setCommandHost();
  setProcessJobs();
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("the Windows shell", () => {
  it("is Git bash from Program Files, else from the path Git registered", () => {
    expect(commandShell()).toEqual({ path: GIT_BASH });
    windows(["D:\\Tools\\Git\\bin\\bash.exe"], "D:\\Tools\\Git");
    expect(commandShell()).toEqual({ path: "D:\\Tools\\Git\\bin\\bash.exe" });
    expect(canonicalExecutable("/bin/sh")).toBe("D:\\Tools\\Git\\bin\\bash.exe");
  });

  it("is never WSL, and without Git nothing runs", () => {
    windows(["C:\\Windows\\System32\\bin\\bash.exe"], "C:\\Windows\\System32");
    expect(commandShell()).toEqual({ why: expect.stringContaining("Install it") });
    expect(canonicalExecutable("/bin/sh")).toEqual({
      why: expect.stringContaining("Git for Windows was not found"),
    });
    expect(safety("C:/Windows/System32/bash.exe -c id").refusal).toContain("WSL");
    expect(safety("wsl rm -rf /").refusal).toContain("WSL");
  });

  it("is what the default `--allow-command /bin/sh` allows, and a missing one stops no start", () => {
    expect(allowedProgram("/bin/sh")).toBe(GIT_BASH);
    windows([]);
    expect(allowedProgram("/bin/sh")).toBeUndefined();
    expect(allowedProgram(process.execPath)).toBe(realpathSync.native(process.execPath));
  });

  it("turns off Git bash's argument rewriting and keeps what programs need to start", () => {
    expect(windowsEnvironment()).toEqual({
      SystemRoot: "C:\\Windows",
      PATHEXT: ".EXE",
      MSYS_NO_PATHCONV: "1",
      MSYS2_ARG_CONV_EXCL: "*",
      NoDefaultCurrentDirectoryInExePath: "1",
    });
    expect(passedCommandEnvironment(undefined, {})["MSYS_NO_PATHCONV"]).toBe("1");
    setCommandHost({ platform: "linux" });
    expect(passedCommandEnvironment(undefined, {})).toEqual({});
  });

  it("gets its arguments quoted the way it reads them, and other programs do not", () => {
    expect(gitBashArguments(GIT_BASH, ["-c", String.raw`echo "a\b"`, ""])).toEqual({
      argv: ['"-c"', String.raw`"echo \"a\\b\""`, '""'],
    });
    expect(gitBashArguments(GIT_BASH, ["C:/x.exe *"])).toEqual({
      argv: [`''"C:/x.exe *"`],
    });
    expect(gitBashArguments("C:\\Program Files\\Git\\usr\\bin\\ls.exe", ["*"])).toEqual({
      argv: ['"*"'],
    });
    expect(gitBashArguments("C:\\Program Files\\nodejs\\node.exe", ["*"])).toBeUndefined();
    setCommandHost({ platform: "linux" });
    expect(gitBashArguments("/bin/sh", ["-c", "ls"])).toBeUndefined();
  });

  it("never hands Git bash an argument it would cut short", () => {
    const script = `echo ${"é".repeat(5_000)}; echo end`;
    const long = gitBashArguments(GIT_BASH, ["-c", script]);
    if (long === undefined || "why" in long) throw new Error("a long script was refused");
    expect(Object.values(long.env ?? {})).toEqual([script]);
    expect(long.argv.join(" ").length).toBeLessThan(200);
    const refused = { why: expect.stringContaining("too long") };
    expect(gitBashArguments(GIT_BASH, ["-c", "x".repeat(40_000)])).toEqual(refused);
    expect(gitBashArguments(GIT_BASH, ["-c", script, "name"])).toEqual(refused);
    expect(
      gitBashArguments("C:\\Program Files\\Git\\usr\\bin\\ls.exe", ["-c", "x".repeat(9_000)]),
    ).toEqual(refused);
  });
});

describe("what the approval reads", () => {
  it.each(["bash.exe", "SH.EXE", "C:\\Program Files\\Git\\bin\\Bash.EXE", "C:/git/bin/sh.exe."])(
    "reads the script of %s",
    (shell) => {
      expect(shellScript(shell, ["-c", "a && b"])).toBe("a && b");
      expect(
        criticalCommandReason(commandPieces(shell, ["-c", "RM.EXE -rf /c"]), "/c/work"),
      ).toContain("recursively deletes");
    },
  );

  it.each([
    "cmd /c dir",
    "CMD.EXE /c dir",
    "powershell -Command ls",
    "'C:/Program Files/PowerShell/7/pwsh.exe' -c ls",
    "./build.bat",
    "npm.cmd test",
    "/c/Windows/System32/WINDOW~1/v1.0/POWERS~1.EXE -c ls",
  ])("asks every time for %s", (line) => {
    expect(safety(line).critical).toContain("cannot follow");
  });

  it.each([
    "runas /user:admin cmd",
    "RUNAS.EXE /user:admin x",
    "'C:/Windows/System32/runas.exe' /user:a x",
    "gsudo whoami",
    "GSudo.EXE whoami",
    "C:/tools/gsudo.exe whoami",
    "sudo.exe whoami",
    "SUDO.EXE whoami",
    "C:/Windows/System32/sudo.exe whoami",
    "powershell -Command 'Start-Process notepad -Verb RunAs'",
    "pwsh.exe -c 'saps x -v:runas'",
    "cmd /c runas /user:admin x",
  ])("refuses the higher rights of %s", (line) => {
    expect(safety(line).refusal).toContain("more privileges");
  });

  it.each(["winpty git push --force", "WINPTY.EXE gsudo whoami", "mintty -e git push"])(
    "asks every time for %s, which starts another program",
    (line) => expect(safety(line).critical).toContain("cannot follow"),
  );

  it.each([
    "/c/./Windows",
    "/c//Windows",
    "/c/Users/me/../..",
    "/cygdrive/c/Windows",
    "'C:\\Windows\\.\\'",
    "'//?/C:/Windows'",
    "/c/PROGRA~1",
    "/c/Windows.",
  ])("asks every time before rm -rf %s", (target) => {
    expect(safety(`rm -rf ${target}`).critical).toContain("recursively deletes");
  });

  it("does not ask every time for an ordinary folder", () => {
    expect(safety("rm -rf /c/work/app/dist").critical).toBeUndefined();
  });

  it.each(["format d:", "FORMAT.COM d: /q", "diskpart /s x.txt"])(
    "asks every time for %s",
    (line) => expect(safety(line).critical).toContain("disk"),
  );

  it("applies a deny path however the path is written", () => {
    const piece = ["C:\\Tools\\X.exe", "go"];
    for (const pattern of ["C:/tools/x.exe go", "c:\\tools\\x go", "/c/tools/x.exe"])
      expect(matchesArgvPrefix(piece, pattern)).toBe(true);
    expect(matchesArgvPrefix(piece, "C:/other/x.exe")).toBe(false);
  });

  it.each([
    ["\\\\host\\share\\x.exe", folder],
    ["//host/share/x.exe", folder],
    ["\\\\?\\UNC\\host\\share\\x.exe", folder],
    ["git", "\\\\host\\share"],
  ])("refuses %s in %s without looking at the network", (executable, cwd) => {
    const call = { executable, argv: [], cwd } as unknown as Parameters<typeof actionForCall>[0];
    expect(actionForCall(call, folder)).toMatchObject({
      status: "refused",
      detail: expect.stringContaining("Network"),
    });
  });

  it("skips a network folder on PATH", () => {
    const file = join(folder, "tool.exe");
    writeFileSync(file, "", { mode: 0o755 });
    expect(resolveProgram("tool.exe", { PATH: folder })).toBe(realpathSync(file));
    // With a second slash it is a network path on Windows, and still the same folder here.
    expect(resolveProgram("tool.exe", { PATH: `/${folder}` })).toBeUndefined();
  });

  it("leaves these names alone elsewhere", () => {
    setCommandHost({ platform: "linux" });
    expect(safety("runas x; gsudo y; sudo.exe z")).toEqual({});
  });
});

/** A stand-in helper: what the real one says, scripted. */
const helper = (script: string) =>
  jobHelper(() => spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "ignore"] }), {
    startStepMs: 2_000,
    replyMs: 2_000,
  });
const serve = (answer: string) =>
  `console.log("ready");require("node:readline").createInterface({input:process.stdin})` +
  `.on("line",line=>{const [key,verb]=line.split(" ");${answer}})`;

/** One step reported late, and `rest` later still: each wait alone is under the limit. */
const slow = (rest: string) =>
  `setTimeout(()=>{console.log("step load");setTimeout(()=>{${rest}},1500)},1500)`;

describe("the job helper", () => {
  it("is not ready when it cannot start or says nothing", async () => {
    await expect(helper("process.exit(1)").ready()).rejects.toThrow("exited");
    await expect(
      jobHelper(() => spawn(join(folder, "missing"), [], { stdio: "pipe" })).ready(),
    ).rejects.toThrow("could not start");
  });

  it("gives each reported step of a start its own time, and names the step it stopped in", async () => {
    await expect(helper(slow(`console.log("ready")`)).ready()).resolves.toBeUndefined();
    await expect(helper(slow(`setInterval(()=>{},1000)`)).ready()).rejects.toThrow("load step");
  });

  it("refuses a failed assignment, and its death fails what it held", async () => {
    await expect(helper(serve(`console.log(key+" fail denied")`)).add(1)).rejects.toThrow("denied");
    const jobs = helper(serve(`if(verb==="add")console.log(key+" ok 0");else process.exit(1)`));
    const job = await jobs.add(1);
    await expect(job.count()).rejects.toThrow("exited");
    await expect(jobs.add(2)).resolves.toBeDefined();
  });
});

const failing = async () => {
  throw new Error("no job");
};

describe("a Windows command", () => {
  const run = (jobs: ProcessJobs, marker: string) => {
    setProcessJobs(jobs);
    return runOwnedCommand({
      executable: process.execPath,
      argv: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`],
      cwd: folder,
      env: {},
      deadlineMs: 10_000,
      maxStdoutBytes: 100,
      maxStderrBytes: 100,
    });
  };
  it.each([
    ["the helper cannot start", { ready: failing, add: failing }],
    ["assignment fails", { ready: async () => {}, add: failing }],
  ])("does not start when %s", async (_, jobs) => {
    const marker = join(folder, "started");
    const result = await run(jobs, marker);
    expect(result.stderr.toString()).toContain("no job");
    expect(result.exitCode).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });

  it("starts only once it is in its job, and ends the job with it", async () => {
    const marker = join(folder, "ran");
    const events: string[] = [];
    let anchor = 0;
    const result = await run(
      {
        ready: async () => {},
        add: async (pid) => {
          anchor = pid;
          // test-lint-allow no-real-sleep: the command must not run during this gap, and that gives no event
          await new Promise((resolve) => setTimeout(resolve, 200));
          events.push(existsSync(marker) ? "ran early" : "assigned");
          return {
            count: async () => 0,
            kill: async () => {
              events.push("killed");
              process.kill(anchor, "SIGKILL");
            },
            close: () => events.push("closed"),
          };
        },
      },
      marker,
    );
    expect(result).toMatchObject({ status: "exited", exitCode: 0 });
    expect(existsSync(marker)).toBe(true);
    expect(events).toEqual(["assigned", "killed", "closed"]);
  });
});
