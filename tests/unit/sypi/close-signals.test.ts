import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const module = fileURLToPath(new URL("../../../apps/sypi/src/close-signals.ts", import.meta.url));

// Runs argv on a pseudo-terminal, relays its output, and exits as it did (128 + signal for a signal).
const PTY = `
import os, pty, sys
status = pty.spawn(sys.argv[1:])
sys.exit(128 + os.WTERMSIG(status) if os.WIFSIGNALED(status) else os.WEXITSTATUS(status))
`;

// Runs argv on a pseudo-terminal nobody reads until the process has ended. macOS keeps an ending process
// ("E") until its output is read, so its state is asked for. 99: it was still running after 8 s.
const UNREAD_PTY = `
import os, pty, subprocess, sys, time
pid, master = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
limit = time.monotonic() + 8
while True:
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    if state == "" or "Z" in state or "E" in state:
        break
    if time.monotonic() > limit:
        os.kill(pid, 9)
        sys.exit(99)
    time.sleep(0.05)
try:
    while os.read(master, 65536):
        pass
except OSError:
    pass
status = os.waitpid(pid, 0)[1]
sys.exit(128 + os.WTERMSIG(status) if os.WIFSIGNALED(status) else os.WEXITSTATUS(status))
`;

/** A client whose close never finishes, so only the forced exit can restore the terminal. */
function run(then: string, terminal = PTY) {
  const script = `
    const { closeOnSignals } = await import(${JSON.stringify(module)});
    closeOnSignals(() => undefined);
    setInterval(() => undefined, 1_000);
    ${then}
  `;
  const result = spawnSync(
    "python3",
    ["-c", terminal, process.execPath, "--input-type=module", "-e", script],
    { encoding: "latin1", input: "", timeout: 15_000 },
  );
  return { status: result.status, output: result.stdout };
}

const RESTORED = "\x1b[?1049l\x1b[?25h";

describe("a client that cannot finish closing", () => {
  it.each([
    ["SIGTERM", 143],
    ["SIGQUIT", 131],
  ])("%s: restores the terminal and dies by the signal", (signal, status) => {
    const ended = run(`process.kill(process.pid, ${JSON.stringify(signal)});`);
    expect(ended.output).toContain(RESTORED);
    expect(ended.status).toBe(status);
  });

  it("SIGTERM: dies by the signal on a terminal that has stopped reading", () => {
    const ended = run(
      `
      const { constants, openSync, writeSync } = await import("node:fs");
      const tty = openSync("/dev/tty", constants.O_WRONLY | constants.O_NONBLOCK);
      try { for (;;) writeSync(tty, "x".repeat(64)); } catch { process.kill(process.pid, "SIGTERM"); }
      `,
      UNREAD_PTY,
    );
    expect(ended.status).toBe(143);
  });

  it.each([
    ["an uncaught error", `setTimeout(() => { throw new Error("late fault"); });`],
    ["an unhandled rejection", `void Promise.reject(new Error("late fault"));`],
  ])("%s: restores the terminal, then names the error", (_what, then) => {
    const ended = run(then);
    expect(ended.output.indexOf(RESTORED)).toBeGreaterThanOrEqual(0);
    expect(ended.output.indexOf("late fault")).toBeGreaterThan(ended.output.indexOf(RESTORED));
    expect(ended.status).toBe(1);
  });
});
