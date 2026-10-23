import { fork, spawn, type ChildProcess, type Serializable } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import assert from "node:assert/strict";

export interface Configuration {
  workspace: string;
  servers?: Record<string, { command: string; args: string[] }>;
}
export interface Input {
  language?: string;
  file?: string;
  position?: number;
  end?: number;
  name?: string;
  query?: string;
  refactor?: string;
  action?: string;
}
class Server {
  private serial = 0;
  private buffer = Buffer.alloc(0);
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  readonly child: ChildProcess;
  private readonly ipc: boolean;
  constructor(child: ChildProcess, ipc: boolean) {
    this.child = child;
    this.ipc = ipc;
    child.on("error", (error) => this.fail(error));
    child.on("exit", () => this.fail(new Error("Language server exited")));
    if (ipc)
      child.on("message", (message: { id: number; value?: unknown; error?: string }) =>
        this.response(message.id, message.value, message.error),
      );
    else {
      assert(child.stdout);
      child.stdout.on("data", (bytes: Buffer) => {
        try {
          this.buffer = Buffer.concat([this.buffer, bytes]);
          if (this.buffer.length > 4 * 1024 * 1024)
            throw new Error("Language server frame overflow");
          for (;;) {
            const boundary = this.buffer.indexOf("\r\n\r\n");
            if (boundary < 0) break;
            const length = Number(
              /Content-Length: (\d+)/iu.exec(this.buffer.subarray(0, boundary).toString())?.[1],
            );
            if (!Number.isSafeInteger(length) || length < 0 || length > 4 * 1024 * 1024)
              throw new Error("Invalid language server frame");
            if (this.buffer.length < boundary + 4 + length) break;
            const message = JSON.parse(
              this.buffer.subarray(boundary + 4, boundary + 4 + length).toString(),
            ) as { id?: number; result?: unknown; error?: { message: string }; method?: string };
            this.buffer = this.buffer.subarray(boundary + 4 + length);
            if (message.method && message.id !== undefined)
              this.send({
                jsonrpc: "2.0",
                id: message.id,
                error: { code: -32601, message: "Client effects unsupported" },
              });
            else if (message.id !== undefined)
              this.response(message.id, message.result, message.error?.message);
          }
        } catch (error) {
          this.fail(new Error(String(error)));
          this.child.kill("SIGKILL");
        }
      });
    }
    child.stderr?.resume();
  }
  private response(id: number, value: unknown, error?: string) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (error) pending.reject(new Error(error));
    else pending.resolve(value);
  }
  private fail(error: Error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
  send(message: unknown) {
    if (this.ipc) {
      assert(this.child.send);
      this.child.send(message as Serializable);
    } else {
      const body = JSON.stringify(message);
      assert(this.child.stdin);
      this.child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    }
  }
  request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    if (signal.aborted) return Promise.reject(new Error("Cancelled"));
    const id = ++this.serial;
    // ES2022 does not expose Promise.withResolvers.
    return new Promise((accept, reject) => {
      const cancel = () => {
        finish();
        this.pending.delete(id);
        this.child.kill("SIGKILL");
        reject(new Error("Cancelled; server terminated"));
      };
      const timer = setTimeout(cancel, 15000);
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
      };
      this.pending.set(id, {
        resolve(value) {
          finish();
          accept(value);
        },
        reject(error) {
          finish();
          reject(error);
        },
      });
      signal.addEventListener("abort", cancel, { once: true });
      this.send(
        this.ipc ? { id, method, ...(params as object) } : { jsonrpc: "2.0", id, method, params },
      );
    });
  }
  async dispose() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = once(this.child, "exit");
    this.child.kill("SIGKILL");
    await exited;
  }
}
export class Backend {
  private readonly servers = new Map<string, Server>();
  readonly workspace: string;
  private readonly config: Configuration;
  constructor(config: Configuration) {
    this.config = config;
    this.workspace = realpathSync(config.workspace);
  }
  async invoke(method: string, input: Input, signal: AbortSignal): Promise<unknown> {
    if (signal.aborted) throw new Error("Cancelled");
    const language = input.language ?? "typescript";
    const builtin = ["typescript", "javascript"].includes(language);
    const configured = this.config.servers?.[language];
    if (!builtin && !configured)
      throw new Error(`Unavailable: no external server configured for ${language}`);
    let file: string | undefined;
    if (input.file) {
      file = realpathSync(resolve(this.workspace, input.file));
      const rel = relative(this.workspace, file);
      if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
        throw new Error("Outside workspace");
    }
    if (!["diagnostics", "symbols"].includes(method) && !file) throw new Error("File required");
    const key = builtin ? "typescript" : language;
    let server = this.servers.get(key);
    if (server && (server.child.exitCode !== null || server.child.signalCode !== null)) {
      this.servers.delete(key);
      server = undefined;
    }
    if (!server) {
      if (builtin)
        server = new Server(
          fork(new URL("./server.js", import.meta.url), [this.workspace], {
            stdio: ["ignore", "ignore", "pipe", "ipc"],
            execArgv: [],
          }),
          true,
        );
      else {
        assert(configured);
        server = new Server(
          spawn(configured.command, configured.args, {
            cwd: this.workspace,
            stdio: ["pipe", "pipe", "pipe"],
          }),
          false,
        );
      }
      this.servers.set(key, server);
      if (!builtin) {
        await server.request(
          "initialize",
          {
            processId: process.pid,
            rootUri: pathToFileURL(this.workspace).href,
            capabilities: { textDocument: { diagnostic: {} } },
          },
          signal,
        );
        server.send({ jsonrpc: "2.0", method: "initialized", params: {} });
      }
    }
    if (builtin) return server.request(method, { ...input, file }, signal);
    if (method === "ast-edit")
      throw new Error("Unavailable: AST refactors support TypeScript/JavaScript only");
    const uri = file ? pathToFileURL(file).href : undefined;
    let position = { line: 0, character: 0 };
    if (file) {
      const text = readFileSync(file, "utf8");
      const before = text.slice(0, input.position ?? 0).split("\n");
      position = { line: before.length - 1, character: (before.at(-1) ?? "").length };
      server.send({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: language, version: 1, text } },
      });
    }
    const methods: Record<string, string> = {
      diagnostics: file ? "textDocument/diagnostic" : "workspace/diagnostic",
      definition: "textDocument/definition",
      references: "textDocument/references",
      rename: "textDocument/rename",
      symbols: "workspace/symbol",
    };
    const requestMethod = methods[method];
    if (!requestMethod) throw new Error("Unsupported request");
    try {
      return await server.request(
        requestMethod,
        {
          ...(uri ? { textDocument: { uri }, position } : {}),
          query: input.query ?? "",
          newName: input.name,
          context: { includeDeclaration: true },
          previousResultIds: [],
        },
        signal,
      );
    } finally {
      if (uri && server.child.exitCode === null && server.child.signalCode === null)
        server.send({
          jsonrpc: "2.0",
          method: "textDocument/didClose",
          params: { textDocument: { uri } },
        });
    }
  }
  async dispose() {
    await Promise.all([...this.servers.values()].map((server) => server.dispose()));
    this.servers.clear();
  }
}
