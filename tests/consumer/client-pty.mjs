import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../dist/apps/sypi/src/main.js", import.meta.url));
const RUNTIME_MAIN = join("dist", "packages", "runtime", "src", "main.js");
// Runs the client on a real 120x40 pseudo-terminal, prints the client's pid on the first line,
// then relays the terminal's output, and our input to it, until the client is gone.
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
typing = True
while True:
    exited = os.waitpid(pid, os.WNOHANG)[0] != 0
    if 0 in select.select([master, 0] if typing else [master], [], [], 0.05)[0]:
        typed = os.read(0, 65536)
        typing = bool(typed)
        while typed:
            try:
                typed = typed[os.write(master, typed):]
            except BlockingIOError:
                select.select([], [master], [])
    try:
        while data := os.read(master, 65536):
            sys.stdout.buffer.write(data)
    except BlockingIOError:
        pass
    sys.stdout.flush()
    if exited:
        break
`;

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits for `check` to hold; a process that is not our child, and its files, raise no event. */
export async function until(check) {
  while (!check()) {
    // test-lint-allow no-real-sleep: polls process and file state that nothing reports, with no private deadline
    await sleep(50);
  }
}

/** Runtime processes serving this state directory, by command line, since the runtime is not the client's child. */
export const runtimesOf = (stateDirectory) =>
  execFileSync("ps", ["-A", "-o", "pid=,command="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(RUNTIME_MAIN) && line.includes(stateDirectory))
    .map((line) => Number(line.trim().split(/\s+/)[0]));

export function fixture(t) {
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
  const launch = async (...settings) => {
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
        // Reports the runtime's model on the terminal, in any terminal, once the client has attached.
        "--set",
        "environment.programStatus=on",
        ...settings.flatMap((setting) => ["--set", setting]),
      ],
      { env, cwd: workspace, stdio: ["pipe", "pipe", "inherit"] },
    );
    let output = "";
    pty.stdout.setEncoding("latin1").on("data", (chunk) => (output += chunk));
    // Waits for the pseudo-terminal to start.
    await until(() => output.includes("\n"));
    const pid = Number(output.slice(0, output.indexOf("\n")));
    owned.add(pid);
    // The client draws before it attaches; only an attached one knows the runtime's model.
    await until(() => output.includes(":model=private-fixture-model"));
    /** Resolves as soon as `text` is printed from now on, with the length of the output by then. */
    const printed = (text) => {
      const from = output.length;
      return new Promise((resolve) => {
        const look = () => {
          if (!output.slice(from).includes(text)) return;
          pty.stdout.off("data", look);
          resolve(output.length);
        };
        pty.stdout.on("data", look);
      });
    };
    return { pid, output: () => output, printed, type: (text) => pty.stdin.write(text) };
  };
  return { root, stateDirectory, launch };
}
