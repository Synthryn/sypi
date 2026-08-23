import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const EXAMPLE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEMO = join(EXAMPLE_ROOT, "dist", "demo.js");
const EXPECT = "expect";
const RENDERED_SCREEN_MARKER = "workspace overview";
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
const TIMEOUT_MS = 20_000;

const skipReason = ptySkipReason();

test(
  "runnable shell demo exits through a POSIX PTY and restores terminal modes",
  { skip: skipReason, timeout: TIMEOUT_MS + 1_000 },
  () => {
    const result = spawnSync(EXPECT, ["-c", expectScript()], {
      cwd: EXAMPLE_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        TERM: "xterm-256color",
      },
      maxBuffer: 256 * 1024,
      timeout: TIMEOUT_MS,
      killSignal: "SIGKILL",
    });

    assert.equal(result.error, undefined, ptyFailure(result));
    assert.equal(result.status, 0, resultOutput(result));
    assert.doesNotMatch(result.stdout, /spawn .*demo\.js/u);
    assert.ok(
      stripAnsi(result.stdout).includes(RENDERED_SCREEN_MARKER),
      `missing rendered screen marker ${JSON.stringify(RENDERED_SCREEN_MARKER)}`,
    );
    for (const sequence of ["\u001b[?25h", "\u001b[?2004l", "\u001b[?1049l"]) {
      assert.ok(
        result.stdout.includes(sequence),
        `missing terminal restoration sequence ${sequence}`,
      );
    }
  },
);

function ptySkipReason() {
  if (!["aix", "darwin", "freebsd", "linux", "openbsd", "sunos"].includes(process.platform)) {
    return "skipped: POSIX PTY smoke is unavailable on this platform";
  }
  const probe = spawnSync(EXPECT, ["-v"], { encoding: "utf8" });
  if (probe.error?.code === "ENOENT" || probe.status !== 0) {
    return "skipped: POSIX PTY dependency 'expect' is not installed";
  }
  return undefined;
}

function ptyFailure(result) {
  const detail = result.error?.message ?? "unknown error";
  return `PTY smoke did not finish within ${TIMEOUT_MS}ms: ${detail}`;
}

function resultOutput(result) {
  return result.stderr || result.stdout;
}

function expectScript() {
  return [
    "set timeout 19",
    "log_user 0",
    `spawn ${tclWord(process.execPath)} ${tclWord(DEMO)}`,
    "expect -re {\\x1b\\[\\?1049h}",
    "log_user 1",
    "stty rows 8 columns 40",
    'after 250 {send -- "x"}',
    'after 500 {send -- "q"}',
    "expect eof",
    "set status [wait]",
    "exit [lindex $status 3]",
  ].join("\n");
}

function stripAnsi(value) {
  return value.replaceAll(ANSI_CSI, "");
}

function tclWord(value) {
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")}"`;
}
