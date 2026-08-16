import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { platform } from "node:os";
import { StringDecoder } from "node:string_decoder";
export const MAX_TERMINAL_OUTPUT_CHUNK_BYTES = 12 * 1024;
export const MAX_REMOTE_TERMINALS = 8;
export const MAX_REMOTE_TERMINAL_LIFETIME_MS = 30 * 60_000;
/** Split output at Unicode code-point boundaries before event serialization. */
export function terminalOutputChunks(text, maxBytes = MAX_TERMINAL_OUTPUT_CHUNK_BYTES) {
  if (maxBytes < 1) throw new Error("terminal output chunk size must be positive");
  if (text === "") return [];
  const chunks = [];
  let current = "";
  let currentBytes = 0;
  for (const character of text) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (current !== "" && currentBytes + characterBytes > maxBytes) {
      chunks.push(current);
      current = "";
      currentBytes = 0;
    }
    current += character;
    currentBytes += characterBytes;
  }
  if (current !== "") chunks.push(current);
  return chunks;
}
function environment() {
  return Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, value]],
    ),
  );
}
function shell() {
  return process.env["SHELL"] ?? (platform() === "win32" ? "powershell.exe" : "/bin/sh");
}
async function ptyModule() {
  try {
    const loaded = await import("node-pty");
    if (typeof loaded === "object" && loaded !== null && typeof loaded.spawn === "function") {
      return loaded;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
export class TerminalService {
  #cwd;
  #events;
  #terminals = new Map();
  #terminalTimers = new Map();
  #starting = 0;
  constructor(cwd, events) {
    this.#cwd = cwd;
    this.#events = events;
  }
  async start(columns = 100, rows = 28) {
    if (this.#terminals.size + this.#starting >= MAX_REMOTE_TERMINALS) {
      return undefined;
    }
    this.#starting += 1;
    const id = randomUUID();
    try {
      const safeColumns = Math.min(400, Math.max(20, Math.trunc(columns)));
      const safeRows = Math.min(200, Math.max(5, Math.trunc(rows)));
      const pty = await ptyModule();
      if (pty !== undefined) {
        const child = pty.spawn(shell(), [], {
          name: "xterm-256color",
          cols: safeColumns,
          rows: safeRows,
          cwd: this.#cwd(),
          env: environment(),
        });
        child.onData((text) => this.#publishOutput(id, text));
        child.onExit((event) => {
          this.#clearLifetime(id);
          this.#terminals.delete(id);
          this.#events.publish("terminal.exit", { id, code: event.exitCode });
        });
        this.#terminals.set(id, child);
        this.#scheduleLifetime(id);
        return { id, pty: true };
      }
      const child = spawn(shell(), [], {
        cwd: this.#cwd(),
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const stdoutDecoder = new StringDecoder("utf8");
      const stderrDecoder = new StringDecoder("utf8");
      const finish = (code) => {
        this.#clearLifetime(id);
        this.#publishOutput(id, stdoutDecoder.end());
        this.#publishOutput(id, stderrDecoder.end());
        this.#terminals.delete(id);
        this.#events.publish("terminal.exit", { id, code: code ?? -1 });
      };
      child.stdout.on("data", (data) => this.#publishOutput(id, stdoutDecoder.write(data)));
      child.stderr.on("data", (data) => this.#publishOutput(id, stderrDecoder.write(data)));
      child.once("error", (error) =>
        this.#publishOutput(id, `\n[terminal error: ${error.message}]\n`),
      );
      child.once("close", finish);
      this.#terminals.set(id, {
        write: (text) => {
          child.stdin.write(text);
        },
        resize: () => {},
        kill: () => child.kill(),
      });
      this.#scheduleLifetime(id);
      return { id, pty: false };
    } finally {
      this.#starting -= 1;
    }
  }
  write(id, text) {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return false;
    try {
      terminal.write(text);
      return true;
    } catch {
      return false;
    }
  }
  resize(id, columns, rows) {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return false;
    try {
      terminal.resize(
        Math.min(400, Math.max(20, Math.trunc(columns))),
        Math.min(200, Math.max(5, Math.trunc(rows))),
      );
      return true;
    } catch {
      return false;
    }
  }
  stop(id) {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return false;
    terminal.kill();
    this.#clearLifetime(id);
    this.#terminals.delete(id);
    return true;
  }
  close() {
    for (const [id, terminal] of this.#terminals) {
      terminal.kill();
      this.#clearLifetime(id);
    }
    this.#terminals.clear();
  }
  #scheduleLifetime(id) {
    const timer = setTimeout(() => {
      this.stop(id);
    }, MAX_REMOTE_TERMINAL_LIFETIME_MS);
    timer.unref?.();
    this.#terminalTimers.set(id, timer);
  }
  #clearLifetime(id) {
    const timer = this.#terminalTimers.get(id);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.#terminalTimers.delete(id);
  }
  #publishOutput(id, text) {
    for (const chunk of terminalOutputChunks(text)) {
      this.#events.publish("terminal.output", { id, text: chunk });
    }
  }
}
