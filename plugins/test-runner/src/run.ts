import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Framework, Settings } from "./config.ts";
import { searchPath, type Plan } from "./plan.ts";
import { stripAnsi, type Parsed } from "./model.ts";
import { parse } from "./parsers/index.ts";

/** Tests finished so far, as far as the runner's output says while it still runs. */
export interface Tally {
  passed: number;
  failed: number;
  skipped: number;
}

/** What one output line says about finished tests; the frameworks that report only at the end say nothing. */
function lineTally(
  framework: Framework,
  line: string,
  tap: { pending: keyof Tally | undefined },
): Partial<Tally> {
  switch (framework) {
    case "node": {
      // A TAP result line is a test or a suite; the `type:` line of its diagnostics says which.
      const m = /^\s*(not )?ok \d+ - (.*)$/u.exec(line);
      if (m) tap.pending = m[1] ? "failed" : /# SKIP/u.test(m[2] ?? "") ? "skipped" : "passed";
      if (!/^\s*type: 'test'$/u.test(line) || tap.pending === undefined) return {};
      const done = tap.pending;
      tap.pending = undefined;
      return { [done]: 1 };
    }
    case "cargo": {
      const m = /^test .+ \.\.\. (ok|FAILED|ignored)/u.exec(line);
      return m
        ? m[1] === "ok"
          ? { passed: 1 }
          : m[1] === "FAILED"
            ? { failed: 1 }
            : { skipped: 1 }
        : {};
    }
    case "go": {
      const m = /"Action":"(pass|fail|skip)".*"Test":/u.exec(line);
      return m
        ? m[1] === "pass"
          ? { passed: 1 }
          : m[1] === "fail"
            ? { failed: 1 }
            : { skipped: 1 }
        : {};
    }
    case "pytest": {
      // `tests/test_a.py ..F.s [ 50%]`: one character per finished test.
      const m = /^\S+\.py\s+([.FEsxX]+)/u.exec(line);
      if (!m) return {};
      const marks = m[1] as string;
      const count = (re: RegExp) => marks.match(re)?.length ?? 0;
      return { passed: count(/\./gu), failed: count(/[FE]/gu), skipped: count(/[sxX]/gu) };
    }
    default:
      return {};
  }
}

/** The fixed environment a test run gets: not the runtime's, so credentials are not inherited. */
function testEnv(config: Settings): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  // The plugin process has a filtered environment: the host hands over the named variables apart.
  const source: NodeJS.ProcessEnv = {
    ...process.env,
    ...(JSON.parse(process.env["SYPI_PLUGIN_ENVIRONMENT"] ?? "{}") as Record<string, string>),
  };
  const passed = Object.fromEntries(
    config.passEnv.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]]])),
  );
  return {
    ...passed,
    PATH: searchPath(),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}

export interface Finished {
  readonly parsed: Parsed;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly truncated: boolean;
  readonly stderr: string;
}

/**
 * Runs `plan` in `root` until it exits, `signal` aborts (the process group is killed) or the timeout
 * passes; `tally` is updated as output arrives. The output is parsed even when the run was cut short.
 */
export async function execute(
  plan: Plan,
  root: string,
  command: () => Promise<readonly string[]>,
  config: Settings,
  signal: AbortSignal,
  tally: Tally,
  reportDir: string,
): Promise<Finished> {
  const [program, ...args] = await command();
  const { promise, resolve } = Promise.withResolvers<
    Omit<Finished, "parsed"> & { stdout: string }
  >();
  let stdout = "";
  let stderr = "";
  let truncated = false;
  let rest = "";
  const tap: { pending: keyof Tally | undefined } = { pending: undefined };
  let timedOut = false;
  const timeout = AbortSignal.timeout(config.timeoutSeconds * 1000);
  const child = spawn(program ?? "", args, {
    cwd: root,
    env: testEnv(config),
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    detached: true,
  });
  const stop = () => {
    timedOut = timeout.aborted;
    try {
      // Test runners start children of their own; the whole group has to go.
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const both = AbortSignal.any([signal, timeout]);
  both.addEventListener("abort", stop, { once: true });
  if (both.aborted) stop();
  const cap = config.maxOutputBytes;
  child.stdout.on("data", (chunk: Buffer) => {
    const piece = chunk.toString("utf8");
    if (stdout.length < cap) stdout += piece;
    else truncated = true;
    const lines = (rest + piece).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const delta = lineTally(plan.framework, line, tap);
      tally.passed += delta.passed ?? 0;
      tally.failed += delta.failed ?? 0;
      tally.skipped += delta.skipped ?? 0;
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < cap) stderr += chunk.toString("utf8");
  });
  const finish = (exitCode: number | null, message = "") => {
    both.removeEventListener("abort", stop);
    resolve({
      exitCode,
      timedOut,
      cancelled: signal.aborted && !timedOut,
      truncated,
      stdout,
      stderr: message === "" ? stderr : `${message}\n${stderr}`,
    });
  };
  child.on("error", (error) => finish(null, error.message));
  child.on("close", (code) => finish(code));
  const done = await promise;
  let report = "";
  if (plan.report !== "") {
    try {
      report = readFileSync(plan.report, "utf8");
    } catch {
      // The runner died before writing it; the output has to speak for it.
    }
  }
  const { stdout: out, ...meta } = done;
  const clean = stripAnsi(out);
  const parsed = parse(plan.framework, {
    root,
    stdout: clean,
    stderr: stripAnsi(done.stderr),
    report: stripAnsi(report),
  });
  rmSync(reportDir, { recursive: true, force: true });
  return { ...meta, parsed };
}

export const reportFolder = () => mkdtempSync(join(tmpdir(), "sypi-tests-"));
