import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { platform } from "node:os";
import { StringDecoder } from "node:string_decoder";
import type { RemoteEventHub } from "./events.ts";

interface TerminalHandle {
  write(text: string): void;
  resize(columns: number, rows: number): void;
  kill(): void;
}

interface PtyProcess extends TerminalHandle {
  onData(handler: (text: string) => void): { dispose(): void };
  onExit(handler: (event: { exitCode: number }) => void): { dispose(): void };
}

interface PtyModule {
  spawn(
    file: string,
    args: readonly string[],
    options: {
      readonly name: string;
      readonly cols: number;
      readonly rows: number;
      readonly cwd: string;
      readonly env: Record<string, string>;
    },
  ): PtyProcess;
}

function environment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, value]],
    ),
  );
}

function shell(): string {
  return process.env["SHELL"] ?? (platform() === "win32" ? "powershell.exe" : "/bin/sh");
}

async function ptyModule(): Promise<PtyModule | undefined> {
  try {
    const loaded: unknown = await import("node-pty");
    if (
      typeof loaded === "object" &&
      loaded !== null &&
      typeof (loaded as { readonly spawn?: unknown }).spawn === "function"
    ) {
      return loaded as PtyModule;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export class TerminalService {
  readonly #cwd: () => string;
  readonly #events: RemoteEventHub;
  readonly #terminals = new Map<string, TerminalHandle>();

  constructor(cwd: () => string, events: RemoteEventHub) {
    this.#cwd = cwd;
    this.#events = events;
  }

  async start(columns = 100, rows = 28): Promise<{ readonly id: string; readonly pty: boolean }> {
    const id = randomUUID();
    const pty = await ptyModule();
    if (pty !== undefined) {
      const child = pty.spawn(shell(), [], {
        name: "xterm-256color",
        cols: columns,
        rows,
        cwd: this.#cwd(),
        env: environment(),
      });
      child.onData((text) => this.#events.publish("terminal.output", { id, text }));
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
    child.stdout.on("data", (data: Buffer) =>
      this.#events.publish("terminal.output", { id, text: stdoutDecoder.write(data) }),
    );
    child.stderr.on("data", (data: Buffer) =>
      this.#events.publish("terminal.output", { id, text: stderrDecoder.write(data) }),
    );
    child.once("exit", (code) => {
      this.#terminals.delete(id);
      this.#events.publish("terminal.exit", { id, code: code ?? -1 });
    });
    this.#terminals.set(id, {
      write: (text) => child.stdin.write(text),
      resize: () => {},
      kill: () => child.kill(),
    });
    return { id, pty: false };
  }

  write(id: string, text: string): boolean {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return false;
    terminal.write(text);
    return true;
  }

  resize(id: string, columns: number, rows: number): boolean {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return false;
    terminal.resize(columns, rows);
    return true;
  }

  stop(id: string): boolean {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) return false;
    terminal.kill();
    this.#terminals.delete(id);
    return true;
  }

  close(): void {
    for (const terminal of this.#terminals.values()) terminal.kill();
    this.#terminals.clear();
  }
}
