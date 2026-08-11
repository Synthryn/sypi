import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { platform } from "node:os";
import { StringDecoder } from "node:string_decoder";
export const MAX_TERMINAL_OUTPUT_CHUNK_BYTES = 12 * 1024;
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
  constructor(cwd, events) {
    this.#cwd = cwd;
    this.#events = events;
  }
  async start(columns = 100, rows = 28) {
    const id = randomUUID();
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
        this.#terminals.delete(id);
        this.#events.publish("terminal.exit", { id, code: event.exitCode });
      });
      this.#terminals.set(id, child);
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
    return { id, pty: false };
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
    this.#terminals.delete(id);
    return true;
  }
  close() {
    for (const terminal of this.#terminals.values()) terminal.kill();
    this.#terminals.clear();
  }
  #publishOutput(id, text) {
    for (const chunk of terminalOutputChunks(text)) {
      this.#events.publish("terminal.output", { id, text: chunk });
    }
  }
}
