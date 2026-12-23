import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { eventually } from "../../../tests/helpers/eventually.ts";
import { bounded, environment, runCommand, verdictOf } from "../src/run.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const node = (script: string, timeoutMs = 60_000, stdin = "") =>
  runCommand({
    argv: [process.execPath, "-e", script],
    cwd: process.cwd(),
    stdin,
    timeoutMs,
    env: environment({ SYPI_HOOK_ID: "t" }),
  });

describe("runCommand", () => {
  it("feeds stdin, reads stdout and the exit code, and gives the command a clean environment", async () => {
    vi.stubEnv("SYPI_TEST_SECRET", "leak");
    const result = await node(
      "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(s.length, process.env.SYPI_TEST_SECRET, process.env.SYPI_HOOK_ID);process.exit(3)})",
      60_000,
      "12345",
    );
    expect(result).toMatchObject({ exit: 3, stdout: "5 undefined t\n", timedOut: false });
  });

  it("kills a command that runs past its timeout, children included", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sypi-hook-kill-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const ready = join(directory, "ready");
    // The timeout fires only once the grandchild exists, however slowly node starts.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // It returns only once every holder of the pipes is gone, and `sleep` outlasts the test limit.
    const running = node(
      `require('node:child_process').spawn('sleep',['600'],{stdio:'inherit'}).on('spawn',()=>require('node:fs').writeFileSync(${JSON.stringify(ready)},''));setInterval(()=>{},1000)`,
      300,
    );
    await eventually(() => expect(existsSync(ready)).toBe(true));
    vi.advanceTimersByTime(300);
    expect(await running).toMatchObject({ exit: null, timedOut: true });
  });

  it("reports a program that does not exist", async () => {
    const result = await runCommand({
      argv: ["/nonexistent/hook"],
      cwd: process.cwd(),
      stdin: "",
      timeoutMs: 60_000,
      env: environment({}),
    });
    expect(result.exit).toBeNull();
    expect(result.error).toContain("ENOENT");
  });

  it("stops reading a command that writes without end", async () => {
    const result = await node("process.stdout.write('x'.repeat(1<<20));");
    expect(result.stdout.length).toBe(64 * 1024);
  });
});

describe("output", () => {
  it("is redacted and cut on a character boundary", () => {
    expect(bounded("token sk-abcdefghijklmnopqrstuvwx here", 100)).not.toContain("sk-abcdef");
    const cut = bounded("é".repeat(20), 9);
    expect(cut).toBe("éééé…");
  });

  it("lets a guard's JSON log lines pass and honours a deny printed after them", () => {
    const base = { stderr: "", ms: 1, timedOut: false, exit: 0 };
    const logs = '{"level":"info"}\n{"msg":"checked"}';
    expect(verdictOf({ ...base, stdout: logs }, 100, true).allow).toBe(true);
    const denied = '{"level":"info"}\n{"decision":"deny","reason":"r"}';
    expect(verdictOf({ ...base, stdout: denied }, 100, true)).toEqual({ allow: false, text: "r" });
    const cut = `{"level":"info"}\n${"x".repeat(64 * 1024)}`.slice(0, 64 * 1024);
    expect(verdictOf({ ...base, stdout: cut }, 100, true).allow).toBe(false);
  });

  it("verdicts: exit 2 refuses, JSON decides, plain text is context", () => {
    const base = { stderr: "", ms: 1, timedOut: false };
    expect(verdictOf({ ...base, exit: 2, stdout: "", stderr: "why" }, 100)).toEqual({
      allow: false,
      text: "why",
    });
    expect(
      verdictOf({ ...base, exit: 0, stdout: '{"decision":"block","reason":"r"}' }, 100),
    ).toEqual({ allow: false, text: "r" });
    expect(
      verdictOf({ ...base, exit: 0, stdout: '{"decision":"allow","context":"c"}' }, 100),
    ).toEqual({ allow: true, text: "c" });
    expect(verdictOf({ ...base, exit: 0, stdout: "{not json" }, 100)).toEqual({
      allow: true,
      text: "{not json",
    });
    expect(verdictOf({ ...base, exit: 1, stdout: "a", stderr: "b" }, 100)).toEqual({
      allow: true,
      text: "a\nb",
    });
  });
});
