import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startOwnedSession, type OwnedSession } from "sypi/sdk/process";
import assert from "node:assert/strict";
import { astSearch } from "./ast-search.ts";
import { outline } from "./outline.ts";
import { presetServer } from "./presets.ts";
import { DEFAULT_LIMITS, type Limits } from "./limits.ts";
import { isRecord } from "sypi/sdk/host";

export interface Configuration {
  workspace: string;
  servers?: Record<string, { command: string; args: string[] }>;
}
/** The settings the host passes in the environment; a malformed value stops the plugin with the reason instead of crashing later. */
export function configuration(value: unknown): Configuration {
  if (!isRecord(value) || typeof value["workspace"] !== "string" || value["workspace"] === "")
    throw new Error("Plugin settings must be an object with a workspace folder");
  const { servers } = value;
  if (servers === undefined) return { workspace: value["workspace"] };
  if (!isRecord(servers)) throw new Error("Plugin settings: servers must be an object");
  const parsed: Record<string, { command: string; args: string[] }> = {};
  for (const [language, server] of Object.entries(servers)) {
    const { command, args } = isRecord(server) ? server : {};
    if (
      typeof command !== "string" ||
      !Array.isArray(args) ||
      !args.every((arg) => typeof arg === "string")
    )
      throw new Error(`Plugin settings: server "${language}" needs a command and a list of args`);
    parsed[language] = { command, args };
  }
  return { workspace: value["workspace"], servers: parsed };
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
  pattern?: string;
  paths?: string[];
  maxResults?: number;
  files?: string[];
  severity?: "error" | "all";
  onlyNew?: boolean;
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
interface OpenedDocument {
  version: number;
  digest: string;
}
/**
 * LSP document versions must increase whenever the content a server sees changes. A version is
 * therefore a function of observed saved content: unchanged content keeps its version, changed
 * content gets a strictly larger one, and a restarted server starts a fresh sequence.
 */
class DocumentVersions {
  private serial = 0;
  private readonly seen = new Map<string, OpenedDocument>();
  open(file: string, text: string): OpenedDocument {
    const hash = digest(text);
    const prior = this.seen.get(file);
    const opened = {
      version: prior?.digest === hash ? prior.version : ++this.serial,
      digest: hash,
    };
    this.seen.set(file, opened);
    return opened;
  }
}
const member = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
/**
 * One server message with every field checked. The built-in server answers in `value`; a language
 * server answers in `result` (where `null` means "nothing found") and may send its own requests
 * with string ids (JSON-RPC allows `integer | string`).
 */
function frame(
  text: string,
  kind: "builtin" | "lsp",
): {
  id?: number | string | undefined;
  result: unknown;
  error?: string | undefined;
  method?: string | undefined;
} {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("Invalid language server frame");
  const id: unknown = Reflect.get(parsed, "id");
  const method: unknown = Reflect.get(parsed, "method");
  const failure: unknown = Reflect.get(parsed, "error");
  const reason: unknown =
    typeof failure === "object" && failure !== null ? Reflect.get(failure, "message") : failure;
  return {
    id: typeof id === "number" || typeof id === "string" ? id : undefined,
    result: Reflect.get(parsed, kind === "builtin" ? "value" : "result"),
    error: typeof reason === "string" ? reason : undefined,
    method: typeof method === "string" ? method : undefined,
  };
}
class Server {
  readonly documents = new DocumentVersions();
  private serial = 0;
  private buffer = Buffer.alloc(0);
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private readonly session: OwnedSession;
  private stopped = false;
  get ended() {
    return this.stopped;
  }
  constructor(
    config: { command: string; args: string[]; workspace: string },
    private readonly builtin: boolean,
  ) {
    this.session = startOwnedSession({
      executable: realpathSync(config.command),
      argv: config.args,
      cwd: config.workspace,
      env: {},
      deadlineMs: 2_147_483_647,
      cleanupBudgetMs: 1000,
      maxStdoutBytes: 0,
      maxStderrBytes: 0,
      maxPendingStdinBytes: 4 * 1024 * 1024,
      onStdout: (bytes) => this.receive(bytes),
    });
    void this.session.completed.then((result) => {
      this.stopped = true;
      this.fail(
        new Error(
          result.cleanup.status === "complete"
            ? "Language server exited"
            : "Language server cleanup uncertain",
        ),
      );
      return undefined;
    });
  }
  private receive(bytes: Buffer) {
    try {
      this.buffer = Buffer.concat([this.buffer, bytes]);
      if (this.buffer.length > 4 * 1024 * 1024) throw new Error("Language server frame overflow");
      for (;;) {
        if (this.builtin) {
          const end = this.buffer.indexOf(10);
          if (end < 0) break;
          const message = frame(this.buffer.subarray(0, end).toString(), "builtin");
          this.buffer = this.buffer.subarray(end + 1);
          if (typeof message.id === "number")
            this.response(message.id, message.result, message.error);
          continue;
        }
        const boundary = this.buffer.indexOf("\r\n\r\n");
        if (boundary < 0) break;
        const length = Number(
          /Content-Length: (\d+)/iu.exec(this.buffer.subarray(0, boundary).toString())?.[1],
        );
        if (!Number.isSafeInteger(length) || length < 0 || length > 4 * 1024 * 1024)
          throw new Error("Invalid language server frame");
        if (this.buffer.length < boundary + 4 + length) break;
        const message = frame(
          this.buffer.subarray(boundary + 4, boundary + 4 + length).toString(),
          "lsp",
        );
        this.buffer = this.buffer.subarray(boundary + 4 + length);
        if (message.method && message.id !== undefined)
          this.send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: "Client effects unsupported" },
          });
        else if (typeof message.id === "number")
          this.response(message.id, message.result, message.error);
      }
    } catch (error) {
      this.fail(new Error(String(error)));
      void this.dispose().catch((failure: unknown) => this.fail(new Error(String(failure))));
    }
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
    const body = JSON.stringify(message);
    void this.session
      .write(
        Buffer.from(
          this.builtin ? `${body}\n` : `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
        ),
      )
      .catch((error: unknown) => this.fail(new Error(String(error))));
  }
  request(
    method: string,
    params: unknown,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<unknown> {
    if (signal.aborted) return Promise.reject(new Error("Cancelled"));
    const id = ++this.serial;
    // ES2022 does not expose Promise.withResolvers.
    return new Promise((accept, reject) => {
      const cancel = () => {
        finish();
        this.pending.delete(id);
        void this.dispose().then(
          () => reject(new Error("Cancelled; server terminated")),
          (error: unknown) => reject(error),
        );
      };
      const timer = setTimeout(cancel, timeoutMs);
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
        this.builtin
          ? { id, method, ...(params as object) }
          : { jsonrpc: "2.0", id, method, params },
      );
    });
  }
  async dispose() {
    this.stopped = true;
    const result = await this.session.stop();
    if (result.cleanup.status !== "complete") throw new Error("Language server cleanup uncertain");
  }
}
export class Backend {
  private readonly servers = new Map<string, Server>();
  readonly workspace: string;
  private readonly config: Configuration;
  constructor(
    config: Configuration,
    // The bundled TypeScript service entrypoint; sits beside this module once built.
    private readonly builtinServer = fileURLToPath(new URL("./server.js", import.meta.url)),
  ) {
    this.config = config;
    this.workspace = realpathSync(config.workspace);
  }
  async invoke(
    method: string,
    input: Input,
    signal: AbortSignal,
    limits: Limits = DEFAULT_LIMITS,
  ): Promise<unknown> {
    if (signal.aborted) throw new Error("Cancelled");
    // Structural search reads files in-process; no language server is involved.
    if (method === "ast-search") return astSearch(this.workspace, input, signal, limits);
    const language = input.language ?? "typescript";
    let file: string | undefined;
    if (input.file) {
      file = realpathSync(resolve(this.workspace, input.file));
      const rel = relative(this.workspace, file);
      if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
        throw new Error("Outside workspace");
    }
    // A file's outline is read in-process with the bundled parser, like structural search.
    if (method === "outline") {
      if (!file) throw new Error("File required");
      return outline(file, this.workspace, limits);
    }
    const timeoutMs = limits.requestTimeoutSeconds * 1000;
    const builtin = ["typescript", "javascript"].includes(language);
    const configured =
      this.config.servers?.[language] ?? presetServer(language, limits.serverPresets);
    if (!builtin && !configured)
      throw new Error(`Unavailable: no external server configured for ${language}`);
    if (!["diagnostics", "symbols"].includes(method) && !file) throw new Error("File required");
    const key = builtin ? "typescript" : language;
    let server = this.servers.get(key);
    if (server?.ended) {
      this.servers.delete(key);
      server = undefined;
    }
    if (!server) {
      if (builtin)
        server = new Server(
          {
            command: process.execPath,
            args: [this.builtinServer, this.workspace],
            workspace: this.workspace,
          },
          true,
        );
      else {
        assert(configured);
        server = new Server(
          { command: configured.command, args: configured.args, workspace: this.workspace },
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
          timeoutMs,
        );
        server.send({ jsonrpc: "2.0", method: "initialized", params: {} });
      }
    }
    if (builtin)
      return this.verifyProposals(
        await server.request(method, { ...input, file }, signal, timeoutMs),
      );
    if (method === "ast-edit")
      throw new Error("Unavailable: AST refactors support TypeScript/JavaScript only");
    const uri = file ? pathToFileURL(file).href : undefined;
    let position = { line: 0, character: 0 };
    // Anything modified after this instant was not seen by the server; +1 absorbs ms truncation.
    const startedAt = Date.now() + 1;
    const opened = new Map<string, OpenedDocument>();
    if (file) {
      const text = readFileSync(file, "utf8");
      const before = text.slice(0, input.position ?? 0).split("\n");
      position = { line: before.length - 1, character: (before.at(-1) ?? "").length };
      const document = server.documents.open(file, text);
      opened.set(file, document);
      server.send({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: {
          textDocument: { uri, languageId: language, version: document.version, text },
        },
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
      const result = await server.request(
        requestMethod,
        {
          ...(uri ? { textDocument: { uri }, position } : {}),
          query: input.query ?? "",
          newName: input.name,
          context: { includeDeclaration: true },
          previousResultIds: [],
        },
        signal,
        timeoutMs,
      );
      if (method === "rename") this.assertFresh(result, opened, startedAt);
      return result;
    } finally {
      if (uri && !server.ended)
        server.send({
          jsonrpc: "2.0",
          method: "textDocument/didClose",
          params: { textDocument: { uri } },
        });
    }
  }
  /**
   * The bundled service stamps each proposal with the digest of the text it analysed. A late
   * response computed from content that has since changed on disk is discarded whole; the host's
   * file revision check remains the final guard when a proposal is applied.
   */
  private verifyProposals(result: unknown): unknown {
    if (!Array.isArray(result) || result.length === 0) return result;
    const stamped: { file: string; revision: string }[] = [];
    for (const item of result) {
      const file = member(item, "file");
      const revision = member(item, "revision");
      if (typeof file !== "string" || typeof revision !== "string") return result;
      stamped.push({ file, revision });
    }
    const current = new Map<string, string | undefined>();
    for (const { file, revision } of stamped) {
      if (!current.has(file)) {
        try {
          current.set(file, digest(readFileSync(file, "utf8")));
        } catch {
          current.set(file, undefined);
        }
      }
      if (current.get(file) !== revision)
        throw new Error(
          `Stale: ${relative(this.workspace, file)} changed after it was analysed; request again`,
        );
    }
    return result.map((item: unknown) =>
      typeof item === "object" && item !== null
        ? Object.fromEntries(Object.entries(item).filter(([key]) => key !== "revision"))
        : item,
    );
  }
  /**
   * A server's WorkspaceEdit is valid only for the document versions it was computed against.
   * Open documents must be echoed at the version we sent and still match the sent content;
   * documents the server read itself must not have been modified since the request began.
   */
  private assertFresh(edit: unknown, opened: Map<string, OpenedDocument>, startedAt: number) {
    if (!edit || typeof edit !== "object") return;
    const changes = member(edit, "changes");
    const documentChanges = member(edit, "documentChanges");
    const targets: { uri: string; version?: number | null }[] =
      typeof changes === "object" && changes !== null
        ? Object.keys(changes).map((uri) => ({ uri }))
        : [];
    if (Array.isArray(documentChanges))
      for (const change of documentChanges) {
        const document = member(change, "textDocument");
        const uri = member(document, "uri");
        const version = member(document, "version");
        if (typeof uri === "string")
          targets.push({
            uri,
            ...(typeof version === "number" || version === null ? { version } : {}),
          });
      }
    for (const { uri, version } of targets) {
      let file: string;
      try {
        file = fileURLToPath(uri);
      } catch {
        throw new Error("Unsupported document URI in language server edit");
      }
      const label = relative(this.workspace, file);
      const open = opened.get(file);
      if (typeof version === "number" && version !== open?.version)
        throw new Error(
          `Stale: ${label} edit is for version ${version}, expected ${open?.version ?? "an unopened document"}; request again`,
        );
      let stale: boolean;
      try {
        stale = open
          ? digest(readFileSync(file, "utf8")) !== open.digest
          : statSync(file).mtimeMs > startedAt;
      } catch {
        stale = true;
      }
      if (stale)
        throw new Error(`Stale: ${label} changed while the request was in flight; request again`);
    }
  }
  async dispose() {
    await Promise.all([...this.servers.values()].map((server) => server.dispose()));
    this.servers.clear();
  }
}
