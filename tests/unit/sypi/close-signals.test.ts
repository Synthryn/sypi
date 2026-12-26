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

/** A client whose close never finishes, so only the forced exit can restore the terminal. */
function run(then: string) {
  const script = `
    const { closeOnSignals } = await import(${JSON.stringify(module)});
    closeOnSignals(() => undefined);
    setInterval(() => undefined, 1_000);
    ${then}
  `;
  const result = spawnSync(
    "python3",
    ["-c", PTY, process.execPath, "--input-type=module", "-e", script],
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
