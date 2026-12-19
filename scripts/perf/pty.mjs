// A real PTY session for the perf runs: spawns the client under pty-host.py and timestamps its output.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HOST = join(dirname(fileURLToPath(import.meta.url)), "pty-host.py");
const TERMINAL_CONTROL = new RegExp(
  String.raw`\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|_[^\x1b]*\x1b\\|[()][0-2A-Z]|[78=>])`,
  "gu",
);
const stripped = (text) => text.replace(TERMINAL_CONTROL, "");

/** Output events are `{ t, text }` with `t` in epoch ms; `waitFor` resolves with the time a pattern first shows. */
export function startPty(command, { cols = 120, rows = 36, env = {}, cwd, silent = false } = {}) {
  const args = [HOST, "--cols", String(cols), "--rows", String(rows)];
  if (silent) args.push("--silent");
  for (const [key, value] of Object.entries(env)) args.push("--env", `${key}=${value}`);
  const host = spawn("python3", [...args, "--", ...command], {
    cwd,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const session = {
    pid: 0,
    spawnedAt: 0,
    chunks: [],
    exited: undefined,
    bytes: 0,
    watchers: new Set(),
    plain: "",
  };
  createInterface({ input: host.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    if (event.e === "spawn") Object.assign(session, { pid: event.pid, spawnedAt: event.t });
    else if (event.e === "out") {
      const raw = Buffer.from(event.b64, "base64");
      const text = raw.toString("utf8");
      session.bytes += raw.length;
      const chunk = { t: event.t, text, bytes: raw.length };
      session.chunks.push(chunk);
      session.plain += stripped(text);
      for (const watcher of session.watchers) watcher(chunk);
    } else if (event.e === "exit") session.exited = event;
  });
  const write = (message) => host.stdin.write(`${JSON.stringify(message)}\n`);
  return Object.assign(session, {
    send: (text) => write({ send: text }),
    resize: (size) => write({ resize: size }),
    /** Resolves `{ t, chunk }` when `test(chunk.text)` first holds for output arriving after `after` (epoch ms). */
    waitFor(test, { after = 0, timeoutMs = 20000 } = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          session.watchers.delete(watch);
          reject(
            new Error(
              `timed out waiting for output (${timeoutMs} ms); tail: ${JSON.stringify(session.plain.slice(-300))}`,
            ),
          );
        }, timeoutMs);
        const watch = (chunk) => {
          if (chunk.t < after || !test(chunk.text, chunk)) return;
          clearTimeout(timer);
          session.watchers.delete(watch);
          resolve(chunk);
        };
        session.watchers.add(watch);
        for (const chunk of session.chunks) watch(chunk);
      });
    },
    async stop() {
      write({ kill: true });
      await new Promise((resolve) =>
        host.exitCode === null ? host.once("close", resolve) : resolve(),
      );
    },
  });
}

export { stripped };
