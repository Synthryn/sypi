import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../dist/apps/sypi/src/main.js", import.meta.url));
const RUNTIME_MAIN = join("dist", "packages", "runtime", "src", "main.js");
// The runtime leaves after its last client detaches: 5 s detach grace, then the 30 s idle timeout.
const RUNTIME_IDLE_EXIT_MS = 35_000;

// Runs the client on a real 120x40 pseudo-terminal, prints the client's pid on the first line,
// then relays the terminal's output until the client is gone.
const PTY = `
import os, sys, struct, fcntl, termios, select
master, slave = os.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
pid = os.fork()
if pid == 0:
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    for fd in (0, 1, 2):
        os.dup2(slave, fd)
    os.close(master)
    os.execv(sys.argv[1], sys.argv[1:])
# The slave stays open here, so the client's last bytes are still readable after it exits.
sys.stdout.buffer.write(b"%d\\n" % pid); sys.stdout.flush()
os.set_blocking(master, False)
while True:
    exited = os.waitpid(pid, os.WNOHANG)[0] != 0
    select.select([master], [], [], 0.05)
    try:
        while data := os.read(master, 65536):
            sys.stdout.buffer.write(data)
    except BlockingIOError:
        pass
    sys.stdout.flush()
    if exited:
        break
`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits for `check` to hold; a process that is not our child, and its files, raise no event. */
async function until(check) {
  while (!check()) {
    // oxlint-disable-next-line test-quality/no-real-sleep -- polls process and file state that nothing reports, with no private deadline
    await sleep(50);
  }
}

/** Runtime processes serving this state directory, by command line, since the runtime is not the client's child. */
const runtimesOf = (stateDirectory) =>
  execFileSync("ps", ["-A", "-o", "pid=,command="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(RUNTIME_MAIN) && line.includes(stateDirectory))
    .map((line) => Number(line.trim().split(/\s+/)[0]));

function fixture(t) {
  assert.ok(
    existsSync(entry),
    `Missing ${entry}; prepare the canonical build with node scripts/build.mjs first. No automatic build is attempted.`,
  );
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-client-signals-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const owned = new Set();
  t.after(() => {
    for (const pid of [...owned, ...runtimesOf(stateDirectory)])
      if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });
  const launch = async () => {
    const env = { ...process.env, HOME: root, TERM: "xterm-256color", LANG: "en_US.UTF-8" };
    delete env.NODE_OPTIONS;
    const pty = spawn(
      "python3",
      [
        "-c",
        PTY,
        process.execPath,
        entry,
        "--state-directory",
        stateDirectory,
        "--workspace",
        workspace,
        "--fixture-provider",
      ],
      { env, cwd: workspace, stdio: ["ignore", "pipe", "inherit"] },
    );
    let output = "";
    pty.stdout.setEncoding("latin1").on("data", (chunk) => (output += chunk));
    // Waits for the pseudo-terminal to start.
    await until(() => output.includes("\n"));
    const pid = Number(output.slice(0, output.indexOf("\n")));
    owned.add(pid);
    // The launcher removes its starting record once the runtime reported ready; a runtime abandoned
    // before then leaves at once, which would prove nothing about the idle exit.
    const starting = join(stateDirectory, "runtime-starting.pid");
    // Waits for the client to draw and a runtime to be ready.
    await until(
      () => runtimesOf(stateDirectory).length > 0 && !existsSync(starting) && output.length > 4096,
    );
    // oxlint-disable-next-line test-quality/no-real-sleep -- nothing outside the client reports that it finished attaching to the runtime
    await sleep(1_000);
    return { pid, output: () => output };
  };
  return { stateDirectory, launch };
}

void describe("client closing signals", { concurrency: true }, () => {
  void it("a lost terminal closes the client without further input, restores the screen, and the runtime it started leaves", async (t) => {
    const { stateDirectory, launch } = fixture(t);
    const client = await launch();
    const [runtime] = runtimesOf(stateDirectory);
    const drawn = client.output().length;
    process.kill(client.pid, "SIGHUP");
    // oxlint-disable-next-line test-quality/no-real-sleep -- the gap between a terminal's SIGHUP and the SIGTERM after it is the input under test
    await sleep(50);
    if (alive(client.pid)) process.kill(client.pid, "SIGTERM");
    // Hangs here if the client outlives SIGHUP and SIGTERM.
    await until(() => !alive(client.pid));
    assert.ok(
      client.output().slice(drawn).includes("\u001b[?1049l"),
      "the alternate screen was not left",
    );
    // Hangs here if the runtime keeps running with no client attached.
    await until(() => !alive(runtime));
  });

  void it("the runtime stays while another client is still attached", async (t) => {
    const { stateDirectory, launch } = fixture(t);
    const first = await launch();
    const second = await launch();
    const runtimes = runtimesOf(stateDirectory);
    assert.equal(runtimes.length, 1, "the second client started its own runtime");
    process.kill(first.pid, "SIGTERM");
    // Hangs here if the client outlives SIGTERM.
    await until(() => !alive(first.pid));
    // oxlint-disable-next-line test-quality/no-real-sleep -- the real runtime's idle-exit window has to pass to show it stayed
    await sleep(RUNTIME_IDLE_EXIT_MS + 5_000);
    assert.ok(alive(runtimes[0]), "the runtime left while a client was attached");
    assert.ok(alive(second.pid), "the other client closed");
  });
});
