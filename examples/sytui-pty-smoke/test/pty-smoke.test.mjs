import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";

const EXAMPLE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEMO = join(EXAMPLE_ROOT, "dist", "program.js");
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
const TIMEOUT_MS = 8_000;
const POSIX_PLATFORMS = new Set(["aix", "darwin", "freebsd", "linux", "openbsd", "sunos"]);
const SCENARIOS = Object.freeze([
  Object.freeze({ name: "q", input: "q", mode: "q" }),
  Object.freeze({ name: "Ctrl-C", input: "\u0003", mode: "ctrl-c" }),
  Object.freeze({ name: "EOF", input: "\u0004", mode: "eof" }),
]);

const nodePty = await loadNodePty();
const primitive = nodePty === null ? detectPtyPrimitive() : "node-pty";
const skipReason = primitive === null ? unsupportedReason() : undefined;

for (const scenario of SCENARIOS) {
  test(
    `public SyTUI facade survives ${scenario.name}, resize, first frame, and restoration`,
    { skip: skipReason, timeout: TIMEOUT_MS + 2_000 },
    async () => {
      assertPtyResult(await runSelectedPrimitive(scenario));
    },
  );
}

function runSelectedPrimitive(scenario) {
  if (primitive === "node-pty") return runWithNodePty(nodePty, scenario);
  if (primitive === "expect") return Promise.resolve(runWithExpect(scenario));
  return runWithScript(scenario);
}

function assertPtyResult(result) {
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.error, undefined, errorMessage(result));
  assert.equal(result.status, 0, output);

  const visible = stripTerminalBytes(output);
  assert.match(visible, /sytui pty smoke/u);
  assert.match(visible, /viewport 80x24/u);
  assert.match(visible, /resize 40x8/u);
  assert.ok((visible.match(/enter/gu)?.length ?? 0) >= 2, "input action did not reach the app");
  assert.ok(output.indexOf("\u001b[?1049h") >= 0, "missing alternate-screen setup");
  for (const sequence of ["\u001b[?25l", "\u001b[?1002h", "\u001b[?1006h", "\u001b[?2004h"]) {
    assert.ok(output.includes(sequence), `missing setup sequence ${JSON.stringify(sequence)}`);
  }
  for (const sequence of [
    "\u001b[?2004l",
    "\u001b[?1006l",
    "\u001b[?1002l",
    "\u001b[?25h",
    "\u001b[?1049l",
  ]) {
    assert.ok(output.includes(sequence), `missing teardown sequence ${JSON.stringify(sequence)}`);
  }
  assert.ok(
    output.indexOf("\u001b[?1049h") < output.lastIndexOf("\u001b[?1049l"),
    "alternate-screen teardown preceded setup",
  );
}

function errorMessage(result) {
  return result.error?.message ?? "PTY process failed";
}

async function loadNodePty() {
  if (!POSIX_PLATFORMS.has(process.platform)) return null;
  try {
    return await import("node-pty");
  } catch {
    return null;
  }
}

function detectPtyPrimitive() {
  if (!POSIX_PLATFORMS.has(process.platform)) return null;
  const expect = spawnSync("expect", ["-v"], { encoding: "utf8" });
  if (!expect.error && expect.status === 0) return "expect";
  const probeArguments =
    process.platform === "linux" ? ["-q", "-c", "true", "/dev/null"] : ["-q", "/dev/null", "true"];
  const script = spawnSync("script", probeArguments, {
    encoding: "utf8",
  });
  if (!script.error && script.status === 0) return "script";
  return null;
}

function unsupportedReason() {
  if (!POSIX_PLATFORMS.has(process.platform)) {
    return "skipped: real POSIX PTYs are unavailable on this platform";
  }
  return "skipped: neither node-pty, expect, nor script is installed for the POSIX PTY smoke";
}

function runWithNodePty(module, scenario) {
  return new Promise((resolve) => {
    const terminal = module.spawn(
      process.execPath,
      [DEMO, ...(scenario.mode === "q" ? [] : [`--${scenario.mode}`])],
      {
        cols: 80,
        cwd: EXAMPLE_ROOT,
        env: { ...process.env, TERM: "xterm-256color" },
        name: "xterm-256color",
        rows: 24,
      },
    );
    let output = "";
    let phase = "initial";
    const settle = once((result) => {
      clearTimeout(timeout);
      completePtyPromise(resolve, { ...result, stderr: "", stdout: output });
    });
    const timeout = setTimeout(() => {
      terminal.kill();
      settle({ error: new Error(`node-pty exceeded ${TIMEOUT_MS}ms`) });
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      output += chunk;
      const visible = stripTerminalBytes(output);
      if (phase === "initial" && visible.includes("viewport 80x24")) {
        phase = "resize";
        terminal.resize(40, 8);
      } else if (phase === "resize" && visible.includes("viewport 40x8")) {
        phase = "enter";
        terminal.write("\r");
        setTimeout(() => {
          phase = "exit";
          terminal.write(scenario.input);
        }, 25);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      setTimeout(() => settle({ signal, status: exitCode }), 5);
    });
  });
}

function runWithExpect(scenario) {
  const result = spawnSync("expect", ["-c", expectScript(scenario)], {
    cwd: EXAMPLE_ROOT,
    encoding: "utf8",
    env: { ...process.env, TERM: "xterm-256color" },
    maxBuffer: 256 * 1024,
    timeout: TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  return {
    error: result.error,
    status: result.status,
    stderr: result.stderr ?? "",
    stdout: result.stdout ?? "",
  };
}

function runWithScript(scenario) {
  return new Promise((resolve) => {
    const child = spawn("script", scriptArguments(scenario), {
      cwd: EXAMPLE_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timers = [
      setTimeout(() => writeInput(child, "\r"), 450),
      setTimeout(() => writeInput(child, scenario.input), 900),
    ];
    const settle = once((result) => {
      clearPtyTimers([timeout, ...timers]);
      completePtyPromise(resolve, { ...result, stderr, stdout });
    });
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      settle({ error: new Error(`script PTY exceeded ${TIMEOUT_MS}ms`) });
    }, TIMEOUT_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (error) => settle({ error }));
    child.once("close", (status, signal) => settle({ status, signal }));
  });
}

function once(handler) {
  let called = false;
  return (value) => {
    if (called) return;
    called = true;
    handler(value);
  };
}

function completePtyPromise(resolve, result) {
  resolve(result);
}

function clearPtyTimers(timers) {
  for (const timer of timers) clearTimeout(timer);
}

function scriptArguments(scenario) {
  const command = ptyShellCommand(scenario.mode);
  if (process.platform === "linux") return ["-qefc", command, "/dev/null"];
  return ["-q", "/dev/null", "sh", "-c", command];
}

function writeInput(child, input) {
  if (!child.stdin.destroyed) child.stdin.write(input);
}

function expectScript(scenario) {
  return [
    "set timeout 7",
    "log_user 1",
    `spawn sh -c ${tclWord(ptyShellCommand(scenario.mode))}`,
    "after 300 {stty rows 8 columns 40}",
    'after 600 {send -- "\\r"}',
    `after 900 {send -- "${expectInput(scenario.input)}"}`,
    "expect eof",
    "set status [wait]",
    "exit [lindex $status 3]",
  ].join("\n");
}

function expectInput(input) {
  if (input === "\u0003") return "\\003";
  if (input === "\u0004") return "\\004";
  return input;
}

function ptyShellCommand(mode) {
  const commandArguments = [process.execPath, DEMO];
  if (mode !== "q") commandArguments.push(`--${mode}`);
  const command = commandArguments.map(shellWord).join(" ");
  return `(sleep 0.25; stty rows 8 columns 40; kill -WINCH $$) & exec ${command}`;
}

function stripTerminalBytes(value) {
  return value.replaceAll(ANSI_CSI, "").replaceAll("\r", "");
}

function tclWord(value) {
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")}"`;
}

function shellWord(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
