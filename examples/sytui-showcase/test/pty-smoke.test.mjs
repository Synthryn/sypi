import assert from "node:assert/strict";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const VIEWPORT = Object.freeze({ columns: 80, rows: 32 });
const TIMEOUT_MS = 8_000;
const nodePty = await loadNodePty();
const ptyAvailable = canSpawnPty();

const testOptions = { timeout: TIMEOUT_MS + 2_000 };
if (!ptyAvailable) {
  void test("renders the catalogue in a PTY, responds to resize, and exits cleanly", {
    ...testOptions,
    skip: "node-pty cannot allocate a local PTY",
  });
} else {
  void test(
    "renders the catalogue in a PTY, responds to resize, and exits cleanly",
    testOptions,
    async () => {
      const output = await collectTerminalOutput(spawnShowcase());
      const visible = stripTerminalBytes(output);
      assert.match(visible, /SyTUI showcase/u);
      assert.match(visible, /80 columns/u);
      assert.match(visible, /40 columns/u);
      assert.match(visible, /themes/u);
      assert.ok(output.includes("\u001b[?1049h"), "missing alternate-screen setup");
      assert.ok(output.includes("\u001b[?1049l"), "missing alternate-screen teardown");
    },
  );
}

async function loadNodePty() {
  if (process.platform === "win32") return null;
  try {
    return await import("node-pty");
  } catch {
    return null;
  }
}

function canSpawnPty() {
  if (nodePty === null || process.platform === "win32") return false;
  try {
    const terminal = nodePty.spawn(process.execPath, ["-e", ""], {
      cols: VIEWPORT.columns,
      cwd: PACKAGE_ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
      rows: VIEWPORT.rows,
    });
    terminal.kill();
    return true;
  } catch {
    return false;
  }
}

function spawnShowcase() {
  return nodePty.spawn(process.execPath, [join("dist", "main.js")], {
    cols: VIEWPORT.columns,
    cwd: PACKAGE_ROOT,
    env: { ...process.env, TERM: "xterm-256color" },
    name: "xterm-256color",
    rows: VIEWPORT.rows,
  });
}

function collectTerminalOutput(terminal) {
  return new Promise((resolve, reject) => {
    let output = "";
    let resized = false;
    let sentExit = false;
    const timeout = setTimeout(() => {
      terminal.kill();
      reject(new Error(`showcase PTY exceeded ${TIMEOUT_MS}ms`));
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      output += chunk;
      const visible = stripTerminalBytes(output);
      if (!resized && visible.includes("80 columns")) {
        resized = true;
        terminal.resize(40, 16);
      } else if (resized && !sentExit && visible.includes("40 columns")) {
        sentExit = true;
        // Ctrl-C is the terminal-native interrupt route. A printable `q`
        // would be delivered to whichever input currently owns focus.
        terminal.write("\u0003");
      }
    });
    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(timeout);
      if (exitCode !== 0 || signal !== 0) {
        reject(
          new Error(`showcase PTY exited with code ${String(exitCode)} signal ${String(signal)}`),
        );
        return;
      }
      resolve(output);
    });
  });
}

function stripTerminalBytes(value) {
  const escape = String.fromCodePoint(0x1b);
  const bell = String.fromCodePoint(0x7);
  const osc = new RegExp(`${escape}\\][^${bell}]*(?:${bell}|${escape}\\\\)`, "gu");
  const csi = new RegExp(`${escape}\\[[0-?]*[ -/]*[@-~]`, "gu");
  const charset = new RegExp(`${escape}[()][0-2A-Z]`, "gu");
  const controls = new RegExp(
    `[${String.fromCodePoint(0)}-${String.fromCodePoint(8)}${String.fromCodePoint(11)}${String.fromCodePoint(12)}${String.fromCodePoint(14)}-${String.fromCodePoint(31)}${String.fromCodePoint(127)}]`,
    "gu",
  );
  return value.replace(osc, "").replace(csi, "").replace(charset, "").replace(controls, "");
}
