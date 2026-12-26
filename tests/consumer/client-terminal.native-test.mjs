import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../dist/apps/sypi/src/main.js", import.meta.url));
// Runs a command on a real pseudo-terminal; unless --silent it answers like a Kitty-class terminal.
const host = fileURLToPath(new URL("../../scripts/perf/pty-host.py", import.meta.url));
// The terminal's line settings before and after the client, and the client's exit status.
const SHELL = `stty -g; "$@"; echo "exit=$?"; stty -g`;
const PLACEHOLDER = "SYPI-MESSAGE-BOX";

/** Waits for `check` to hold; the pseudo-terminal's output is the only signal there is. */
async function until(check) {
  while (!check()) {
    // test-lint-allow no-real-sleep: polls another process's screen, with no private deadline
    await sleep(25);
  }
}

async function startAndQuit(t, hostArguments, signal) {
  assert.ok(existsSync(entry), `Missing ${entry}; build it first with node scripts/build.mjs.`);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-client-terminal-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const client = [process.execPath, entry, "--fixture-provider"];
  client.push("--state-directory", stateDirectory, "--workspace", workspace);
  client.push("--set", "environment.programStatus=on");
  client.push("--set", `labels.composerPlaceholder=${PLACEHOLDER}`);
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const pty = spawn(
    "python3",
    [host, ...hostArguments, "--env", `HOME=${root}`, "--", "sh", "-c", SHELL, "sh", ...client],
    { env, cwd: workspace, stdio: ["pipe", "pipe", "inherit"] },
  );
  let output = "";
  let ended = false;
  createInterface({ input: pty.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    if (event.e === "out") output += Buffer.from(event.b64, "base64").toString("latin1");
    ended ||= event.e === "exit";
  });
  t.after(() => {
    pty.kill("SIGKILL");
    // The runtime is not the client's child and would idle on: find it by its state directory.
    for (const line of execFileSync("ps", ["-A", "-o", "pid=,command="], {
      encoding: "utf8",
    }).split("\n")) {
      if (line.includes(stateDirectory))
        process.kill(Number(line.trim().split(/\s+/)[0]), "SIGKILL");
    }
    rmSync(root, { recursive: true, force: true });
  });
  const send = (text) => pty.stdin.write(`${JSON.stringify({ send: text })}\n`);
  // A first launch opens the setup screen over the message box.
  await until(() => output.includes("Skip setup"));
  send("\u001b");
  await until(
    () => output.includes(PLACEHOLDER) && output.includes(":model=private-fixture-model"),
  );
  if (signal) {
    const running = execFileSync("ps", ["-A", "-o", "pid=,command="], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find((words) => words[2] === entry && words.includes(stateDirectory));
    process.kill(Number(running[0]), signal);
  } else send("\u0004");
  await until(() => ended);
  return output;
}

function assertRestored(output, status = 0) {
  assert.ok(output.includes(`exit=${status}`), `the client did not exit with status ${status}`);
  const settings = [...output.matchAll(/^([0-9a-z=:]{40,})\r?$/gmu)].map((found) => found[1]);
  assert.equal(settings.length, 2, "stty did not report the settings before and after");
  assert.equal(settings[1], settings[0], "the line settings were not restored (raw mode left on)");
  // Each mode the client switched must end where the shell had it.
  for (const [mode, on, off] of [
    ["alternate screen", "?1049h", "?1049l"],
    ["cursor visibility", "?25l", "?25h"],
    ["mouse tracking", "?1003h", "?1003l"],
    ["SGR mouse", "?1006h", "?1006l"],
    ["bracketed paste", "?2004h", "?2004l"],
  ]) {
    const set = output.lastIndexOf(`\u001b[${on}`);
    assert.ok(set >= 0, `${mode} was never switched on`);
    assert.ok(output.lastIndexOf(`\u001b[${off}`) > set, `${mode} was not restored`);
  }
}

void describe("client terminal", { concurrency: true, skip: process.platform === "win32" }, () => {
  void it("starts, shows the message box, quits and restores the terminal", async (t) => {
    assertRestored(await startAndQuit(t, ["--silent"]));
  });

  void it("restores the terminal when a closing signal ends it", async (t) => {
    assertRestored(await startAndQuit(t, ["--silent"], "SIGTERM"), 143);
  });

  void it("does the same with graphics on, and deletes its images", async (t) => {
    const output = await startAndQuit(t, []);
    assertRestored(output);
    const drawn = output.lastIndexOf("\u001b_Ga=T");
    assert.ok(output.includes("\u001b_G"), "no graphics were sent");
    assert.ok(output.lastIndexOf("\u001b_Ga=d") > drawn, "images were left on the terminal");
  });
});
