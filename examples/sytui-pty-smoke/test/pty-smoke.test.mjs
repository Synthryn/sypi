import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { SYTUI_CORE_CONTRACT_ID, SYTUI_CORE_REVISION } from "@sytui/spec";

const EXAMPLE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEMO = join(EXAMPLE_ROOT, "dist", "program.js");
const PROGRAM_SOURCE = join(EXAMPLE_ROOT, "src", "program.ts");
const BUILD_CONFIG = join(EXAMPLE_ROOT, "tsconfig.build.json");
const LINT_CONFIG = join(EXAMPLE_ROOT, "tsconfig.oxlint.json");
const PACKAGE_MANIFEST = join(EXAMPLE_ROOT, "package.json");
const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");
const ALT_SCREEN_SETUP = "\u001b[?1049h";
const ALT_SCREEN_TEARDOWN = "\u001b[?1049l";
const TIMEOUT_MS = 8_000;
const CORE_SPEC_REVISION = `${SYTUI_CORE_CONTRACT_ID}:${SYTUI_CORE_REVISION}`;
const POSIX_PLATFORMS = new Set(["aix", "darwin", "freebsd", "linux", "openbsd", "sunos"]);
const SCENARIOS = Object.freeze([
  Object.freeze({ name: "q", input: "q", mode: "q" }),
  Object.freeze({ name: "Ctrl-C", input: "\u0003", mode: "ctrl-c" }),
  Object.freeze({ name: "EOF", input: "\u0004", mode: "eof" }),
  Object.freeze({
    name: "split-byte arrow input",
    inputChunks: ["\u001b", "[", "A"],
    mode: "split",
  }),
  Object.freeze({
    name: "split-byte probe reply",
    inputChunks: ["\u001b", "]1;ok", "\u0007"],
    mode: "probe",
  }),
  Object.freeze({ name: "Ctrl-Z teardown", input: "\u001a", mode: "suspend" }),
  Object.freeze({ name: "job-control suspend/resume", input: "\u0003", mode: "job-control" }),
]);
const AMBIENT_ROUTE = readAmbientRoute();
const MOUSE_SETUP = "\u001b[?1002h";
const MOUSE_EXTENDED_SETUP = "\u001b[?1006h";
const MOUSE_TEARDOWN = "\u001b[?1002l";
const MOUSE_EXTENDED_TEARDOWN = "\u001b[?1006l";
const BRACKETED_PASTE_SETUP = "\u001b[?2004h";
const BRACKETED_PASTE_TEARDOWN = "\u001b[?2004l";

const nodePty = await loadNodePty();
const primitive = nodePty === null ? detectPtyPrimitive() : "node-pty";
const skipReason = primitive === null ? unsupportedReason() : undefined;

void test("keeps the PTY consumer on the supported facade boundary", () => {
  const manifest = JSON.parse(readFileSync(PACKAGE_MANIFEST, "utf8"));
  assert.deepEqual(manifest.peerDependencies, { sytui: "0.0.0" });

  const source = readFileSync(PROGRAM_SOURCE, "utf8");
  assert.match(source, /from "sytui"/u);
  assert.match(source, /from "sytui[/]ui"/u);
  assert.doesNotMatch(source, /@sytui[/]/u);

  for (const configPath of [BUILD_CONFIG, LINT_CONFIG]) {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(config.compilerOptions.paths["sytui/ui"][0], "../../packages/sytui/dist/ui.d.ts");
    assert.equal(config.compilerOptions.paths.sytui[0], "../../packages/sytui/dist/index.d.ts");
    assert.doesNotMatch(JSON.stringify(config.compilerOptions.paths), /@sytui[/]/u);
  }

  const compiled = readFileSync(DEMO, "utf8");
  assert.match(compiled, /from "sytui[/]ui"/u);
  assert.doesNotMatch(compiled, /from "@sytui[/]/u);
});

void test("declares local PTY capability observations without release claims", () => {
  const matrix = JSON.parse(readFileSync(join(EXAMPLE_ROOT, "route-capabilities.json"), "utf8"));
  assert.equal(matrix.schemaVersion, 1);
  assert.equal(matrix.matrixRevision, "sytui.pty-smoke:0.3");
  assert.equal(matrix.specRevision, CORE_SPEC_REVISION);
  assert.equal(matrix.route.routeClass, "posix-pty");
  assert.equal(matrix.route.observed, true);
  assert.equal(matrix.route.physicalRouteClaim, false);
  assert.equal(matrix.route.releaseAdmission, "not-admitted");
  assert.deepEqual(matrix.route.receipt, {
    status: "observed",
    state: "observed",
    physicalRouteClaim: false,
    specRevision: CORE_SPEC_REVISION,
    source: "local PTY smoke test output",
  });
  assert.deepEqual(
    matrix.capabilities.map((capability) => capability.state),
    Array.from({ length: matrix.capabilities.length }, () => "observed"),
  );
  assert.deepEqual(
    matrix.capabilities.map((capability) => capability.id),
    [
      "split-byte-input",
      "probe-reply",
      "resize",
      "q-teardown",
      "ctrl-c-teardown",
      "eof-teardown",
      "suspend-like-teardown",
    ],
  );
  assert.deepEqual(
    matrix.capabilities.map((capability) => [
      capability.receipt.status,
      capability.receipt.state,
      capability.receipt.physicalRouteClaim,
      capability.receipt.specRevision,
      capability.receipt.source,
    ]),
    Array.from({ length: matrix.capabilities.length }, () => [
      "observed",
      "observed",
      false,
      CORE_SPEC_REVISION,
      "local PTY smoke test output",
    ]),
  );
  assert.deepEqual(
    matrix.unobservedRoutes.map((route) => [route.state, route.physicalRouteClaim]),
    Array.from({ length: matrix.unobservedRoutes.length }, () => ["unknown", false]),
  );
  assert.deepEqual(
    matrix.unobservedRoutes.map((route) => [route.id, route.route, route.routeClass]),
    [
      ["windows-conpty", "conpty", "conpty"],
      ["tmux", "tmux", "multiplexer"],
      ["zellij", "zellij", "multiplexer"],
      ["screen", "screen", "multiplexer"],
      ["ssh", "ssh", "ssh"],
      ["proxied-stdio", "proxy", "proxy"],
      ["suspend-resume", "suspend", "suspend"],
    ],
  );
  assert.deepEqual(
    matrix.unobservedRoutes.map((route) => [
      route.receipt.status,
      route.receipt.state,
      route.receipt.physicalRouteClaim,
      route.receipt.specRevision,
      route.receipt.reason,
    ]),
    Array.from({ length: matrix.unobservedRoutes.length }, () => [
      "skipped",
      "unknown",
      false,
      CORE_SPEC_REVISION,
      "no worker evidence was supplied",
    ]),
  );
});

for (const scenario of SCENARIOS) {
  void test(
    `public SyTUI facade survives ${scenario.name}, resize, first frame, and restoration`,
    {
      skip: scenarioSkipReason(scenario),
      timeout: TIMEOUT_MS + 2_000,
    },
    async () => {
      assertPtyResult(scenario, await runSelectedPrimitive(scenario));
    },
  );
}

function runSelectedPrimitive(scenario) {
  if (primitive === "node-pty") return runWithNodePty(nodePty, scenario);
  if (primitive === "expect") return Promise.resolve(runWithExpect(scenario));
  return runWithScript(scenario);
}

function scenarioSkipReason(scenario) {
  if (skipReason !== undefined) return skipReason;
  if (scenario.mode === "job-control" && primitive !== "node-pty") {
    return "skipped: job-control PTY coverage requires node-pty";
  }
  return undefined;
}

function assertPtyResult(scenario, result) {
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.error, undefined, errorMessage(result));
  assert.equal(result.status, 0, output);

  const visible = stripTerminalBytes(output);
  assert.match(visible, /sytui pty smoke/u);
  assert.match(visible, /viewport 80x24/u);
  assert.match(visible, /resize 40x8/u);
  assert.ok((visible.match(/enter/gu)?.length ?? 0) >= 2, "input action did not reach the app");
  assert.ok(output.includes(ALT_SCREEN_SETUP), "missing alternate-screen setup");
  const setupSequences = ["\u001b[?25l"];
  const teardownSequences = ["\u001b[?25h", "\u001b[?1049l"];
  if (AMBIENT_ROUTE === null) {
    setupSequences.push(MOUSE_SETUP, MOUSE_EXTENDED_SETUP, BRACKETED_PASTE_SETUP);
    teardownSequences.push(BRACKETED_PASTE_TEARDOWN, MOUSE_EXTENDED_TEARDOWN, MOUSE_TEARDOWN);
  }
  for (const sequence of setupSequences) {
    assert.ok(output.includes(sequence), `missing setup sequence ${JSON.stringify(sequence)}`);
  }
  for (const sequence of teardownSequences) {
    assert.ok(output.includes(sequence), `missing teardown sequence ${JSON.stringify(sequence)}`);
  }
  if (AMBIENT_ROUTE !== null) {
    for (const sequence of [
      MOUSE_SETUP,
      MOUSE_EXTENDED_SETUP,
      MOUSE_TEARDOWN,
      MOUSE_EXTENDED_TEARDOWN,
      BRACKETED_PASTE_SETUP,
      BRACKETED_PASTE_TEARDOWN,
    ]) {
      assert.equal(
        output.includes(sequence),
        false,
        `route ${AMBIENT_ROUTE} unexpectedly enabled mouse capture`,
      );
    }
  }
  assert.ok(
    output.indexOf(ALT_SCREEN_SETUP) < output.lastIndexOf(ALT_SCREEN_TEARDOWN),
    "alternate-screen teardown preceded setup",
  );
  if (scenario.mode === "job-control") {
    assert.ok(
      countOccurrences(output, ALT_SCREEN_SETUP) >= 2,
      "job-control resume did not reacquire alternate screen",
    );
  }
}

function errorMessage(result) {
  return result.error?.message ?? "PTY process failed";
}

function readAmbientRoute() {
  if (typeof process.env.TMUX === "string" && process.env.TMUX.length > 0) return "tmux";
  if (typeof process.env.ZELLIJ === "string" && process.env.ZELLIJ.length > 0) return "zellij";
  if (typeof process.env.STY === "string" && process.env.STY.length > 0) return "screen";
  if (typeof process.env.SSH_TTY === "string" && process.env.SSH_TTY.length > 0) return "ssh";
  return null;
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
    let resumeAltBaseline = 0;
    let resumeSent = false;
    let resumeTimer = null;
    const settle = once((result) => {
      clearPtyTimers(resumeTimer === null ? [timeout] : [timeout, resumeTimer]);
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
        if (scenario.mode === "job-control") {
          setTimeout(() => {
            if (phase !== "enter") return;
            resumeAltBaseline = countOccurrences(output, ALT_SCREEN_SETUP);
            phase = "suspended";
            sendSignalIfAlive(terminal.pid, "SIGTSTP");
            resumeTimer = setTimeout(() => {
              resumeTimer = null;
              if (phase !== "suspended") return;
              resumeSent = true;
              sendSignalIfAlive(terminal.pid, "SIGCONT");
            }, 200);
          }, 25);
        } else {
          setTimeout(() => {
            phase = "exit";
            writeScenarioInput(terminal, scenario);
          }, 25);
        }
      } else if (
        scenario.mode === "job-control" &&
        phase === "suspended" &&
        resumeSent &&
        countOccurrences(output, ALT_SCREEN_SETUP) > resumeAltBaseline
      ) {
        phase = "exit";
        setTimeout(() => writeScenarioInput(terminal, scenario), 25);
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      setTimeout(() => settle({ signal, status: exitCode }), 5);
    });
  });
}

function sendSignalIfAlive(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (cause) {
    if (cause?.code !== "ESRCH") throw cause;
  }
}

function countOccurrences(value, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const index = value.indexOf(needle, offset);
    if (index < 0) return count;
    count += 1;
    offset = index + needle.length;
  }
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
    const timers = [setTimeout(() => writeInput(child, "\r"), 450)];
    for (const [index, chunk] of scenarioChunks(scenario).entries()) {
      timers.push(setTimeout(() => writeInput(child, chunk), 900 + index * 25));
    }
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
  const inputCommands = scenarioChunks(scenario).map(
    (chunk, index) => `after ${900 + index * 25} {send -- "${expectInput(chunk)}"}`,
  );
  return [
    "set timeout 7",
    "log_user 1",
    `spawn sh -c ${tclWord(ptyShellCommand(scenario.mode))}`,
    "after 300 {stty rows 8 columns 40}",
    'after 600 {send -- "\\r"}',
    ...inputCommands,
    "expect eof",
    "set status [wait]",
    "exit [lindex $status 3]",
  ].join("\n");
}

function expectInput(input) {
  if (input === "\u0003") return "\\003";
  if (input === "\u0004") return "\\004";
  if (input === "\u0007") return "\\007";
  if (input === "\u001a") return "\\032";
  if (input === "\u001b") return "\\033";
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

function scenarioChunks(scenario) {
  return scenario.inputChunks ?? [scenario.input];
}

function writeScenarioInput(terminal, scenario) {
  for (const chunk of scenarioChunks(scenario)) terminal.write(chunk);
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
