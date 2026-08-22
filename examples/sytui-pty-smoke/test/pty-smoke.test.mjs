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

const nodePty = await loadNodePty();
const primitive = nodePty === null ? detectPtyPrimitive() : "node-pty";
const skipReason = primitive === null ? unsupportedReason() : undefined;

test(
  "public SyTUI facade survives keyboard input, PTY resize, output, and teardown",
  { skip: skipReason, timeout: TIMEOUT_MS + 2_000 },
  async () => {
    assertPtyResult(await runSelectedPrimitive());
  },
);

function runSelectedPrimitive() {
  if (primitive === "node-pty") return runWithNodePty(nodePty);
  if (primitive === "expect") return Promise.resolve(runWithExpect());
  return runWithScript();
}

function assertPtyResult(result) {
  assert.equal(result.error, undefined, errorMessage(result));
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const visible = stripTerminalBytes(`${result.stdout}\n${result.stderr}`);
  assert.match(visible, /sytui pty smoke/u);
  assert.match(visible, /keyboard waiting/u);
  assert.match(visible, /enter/u);
  assert.match(visible, /resize 40x8/u);
  for (const sequence of ["\u001b[?25h", "\u001b[?2004l", "\u001b[?1049l"]) {
    assert.ok(result.stdout.includes(sequence), `missing teardown sequence ${sequence}`);
  }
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
  return "skipped: neither expect nor script is installed for the POSIX PTY smoke";
}

function runWithExpect() {
  const result = spawnSync("expect", ["-c", expectScript()], {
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

function runWithNodePty(module) {
  return new Promise((resolve) => {
    const terminal = module.spawn(process.execPath, [DEMO], {
      cols: 80,
      cwd: EXAMPLE_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: 24,
    });
    let stdout = "";
    const resize = setTimeout(() => terminal.resize(40, 8), 150);
    const enter = setTimeout(() => terminal.write("\r"), 300);
    const quit = setTimeout(() => terminal.write("q"), 600);
    const settle = once((result) => {
      clearPtyTimers([resize, enter, quit, timeout]);
      completePtyPromise(resolve, { ...result, stderr: "", stdout });
    });
    const timeout = setTimeout(() => {
      terminal.kill();
      settle({ error: new Error(`node-pty exceeded ${TIMEOUT_MS}ms`) });
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      stdout += chunk;
    });
    terminal.onExit(({ exitCode, signal }) => settle({ signal, status: exitCode }));
  });
}

function runWithScript() {
  return new Promise((resolve) => {
    const child = spawn("script", scriptArguments(), {
      cwd: EXAMPLE_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timers = [
      setTimeout(() => writeInput(child, "\r"), 450),
      setTimeout(() => writeInput(child, "q"), 900),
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

function scriptArguments() {
  const command = ptyShellCommand();
  if (process.platform === "linux") return ["-qefc", command, "/dev/null"];
  return ["-q", "/dev/null", "sh", "-c", command];
}

function writeInput(child, input) {
  if (!child.stdin.destroyed) child.stdin.write(input);
}

function expectScript() {
  return [
    "set timeout 7",
    "log_user 1",
    `spawn sh -c ${tclWord(ptyShellCommand())}`,
    "after 150 {stty rows 8 columns 40}",
    'after 300 {send -- "\\r"}',
    'after 600 {send -- "q"}',
    "expect eof",
    "set status [wait]",
    "exit [lindex $status 3]",
  ].join("\n");
}

function ptyShellCommand() {
  return `(sleep 0.25; kill -WINCH $$) & exec ${shellWord(process.execPath)} ${shellWord(DEMO)}`;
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
