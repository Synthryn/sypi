import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startOwnedSession, type OwnedSession } from "@synthryn/sypi/sdk/process";
import { astSearch, walk } from "./ast-search.ts";
import { workspaceConfig, workspaceDiagnostics } from "./ts-client.ts";
import type { GrammarStore } from "./grammars.ts";
import { treeLanguage, treeSearch } from "./tree.ts";
import { outline } from "./outline.ts";
import {
  languageOfFile,
  localDirectories,
  lspLanguageId,
  presetServer,
  resolveCommand,
  searchDirectories,
} from "./presets.ts";
import { serverTable } from "./server-table.ts";
import { changedSince, filesystemNow } from "./fs-clock.ts";
import { PROJECT_FILE, readProjectServers } from "./project-servers.ts";
import { DEFAULT_LIMITS, type Limits } from "./limits.ts";
import { TSC_MISSING, tscExecutable } from "./tsc-binary.ts";
import { isRecord, plural } from "@synthryn/sypi/sdk/host";

/** Files opened for a workspace symbol search when the workspace has no tsconfig.json. */
const SYMBOL_FILES = 500;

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
  /** One-based line; with `symbol` the column is where that text starts on the line. */
  line?: number;
  symbol?: string;
  /** Which occurrence (one-based, default 1) of `symbol` on the line (in the file when no line). */
  occurrence?: number;
  /** Code action to take: its title (or part of it) or its number in the listing. */
  choose?: string;
  /** New path of a file rename. */
  to?: string;
  /** Seconds this request may take, instead of the `requestTimeoutSeconds` setting. */
  timeout?: number;
  /** Matches of `ast-search` to pass over before the first one returned. */
  skip?: number;
  /** The natural-language question of `code.ask`. */
  question?: string;
}
/** Asked before a language server starts; resolves to the person's answer. */
export type LaunchConsent = (server: {
  language: string;
  command: string;
  args: string[];
}) => Promise<boolean>;
interface Located {
  /** UTF-16 offsets of the symbol (or line) in the file. */
  offset: number;
  end: number;
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
}
const pointOf = (text: string, offset: number) => {
  const before = text.slice(0, offset).split("\n");
  return { line: before.length - 1, character: (before.at(-1) ?? "").length };
};
/** The zero-based position a tool names: a UTF-16 offset, or a line (and the symbol on it). */
export function locate(text: string, input: Input): Located {
  let offset = input.position ?? 0;
  let end = input.end ?? offset;
  if (input.line !== undefined || input.symbol !== undefined) {
    let from = 0;
    let to = text.length;
    if (input.line !== undefined) {
      const starts = [0];
      for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
        starts.push(at + 1);
      from = starts[input.line - 1] ?? -1;
      if (from < 0)
        throw new Error(
          `Line ${String(input.line)} is outside the file (1 to ${String(starts.length)})`,
        );
      to = starts[input.line] === undefined ? text.length : (starts[input.line] as number) - 1;
      if (text[to - 1] === "\r") to--;
    }
    const place = input.line === undefined ? "the file" : `line ${String(input.line)}`;
    if (input.symbol === undefined) {
      // A line alone: its first character of code, spanning the whole line for range requests.
      offset = from + (/^\s*/u.exec(text.slice(from, to))?.[0].length ?? 0);
      end = to;
    } else {
      const wanted = input.occurrence ?? 1;
      let found = -1;
      let seen = 0;
      for (
        let at = text.indexOf(input.symbol, from);
        at >= 0 && at + input.symbol.length <= to;
        at = text.indexOf(input.symbol, at + 1)
      )
        if (++seen === wanted) {
          found = at;
          break;
        }
      if (found < 0)
        throw new Error(
          seen === 0
            ? `Symbol "${input.symbol}" not found on ${place}`
            : `Symbol "${input.symbol}" occurs ${plural(seen, "time")} on ${place}, not ${String(wanted)}`,
        );
      offset = found;
      end = found + input.symbol.length;
    }
  }
  const [a, b] = [pointOf(text, offset), pointOf(text, end)];
  return {
    offset,
    end,
    line: a.line,
    character: a.character,
    endLine: b.line,
    endCharacter: b.character,
  };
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
function frame(text: string): {
  id?: number | string | undefined;
  result: unknown;
  error?: string | undefined;
  method?: string | undefined;
  params?: unknown;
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
    result: Reflect.get(parsed, "result"),
    error: typeof reason === "string" ? reason : undefined,
    method: typeof method === "string" ? method : undefined,
    params: Reflect.get(parsed, "params"),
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
  /** What the server said it can do in its `initialize` answer. */
  capabilities: unknown;
  private readonly published = new Map<string, { items: unknown[]; at: number }>();
  get ended() {
    return this.stopped;
  }
  /** The reason the server last failed a request or exited. */
  lastError: string | undefined;
  get pid() {
    return this.session.pid;
  }
  /** Whether the server answers `textDocument/diagnostic`; one that does not only pushes. */
  get pullsDiagnostics() {
    return member(this.capabilities, "diagnosticProvider") !== undefined;
  }
  /** Whether it can also check the whole workspace in one `workspace/diagnostic` request. */
  get pullsWorkspaceDiagnostics() {
    return member(member(this.capabilities, "diagnosticProvider"), "workspaceDiagnostics") === true;
  }
  constructor(config: {
    command: string;
    args: string[];
    workspace: string;
    env?: Record<string, string> | undefined;
  }) {
    this.session = startOwnedSession({
      executable: realpathSync(config.command),
      argv: config.args,
      cwd: config.workspace,
      env: config.env ?? {},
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
            : uncertain(result.cleanup).message,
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
        const boundary = this.buffer.indexOf("\r\n\r\n");
        if (boundary < 0) break;
        const length = Number(
          /Content-Length: (\d+)/iu.exec(this.buffer.subarray(0, boundary).toString())?.[1],
        );
        if (!Number.isSafeInteger(length) || length < 0 || length > 4 * 1024 * 1024)
          throw new Error("Invalid language server frame");
        if (this.buffer.length < boundary + 4 + length) break;
        const message = frame(this.buffer.subarray(boundary + 4, boundary + 4 + length).toString());
        this.buffer = this.buffer.subarray(boundary + 4 + length);
        if (message.method && message.id !== undefined)
          this.send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: "Client effects unsupported" },
          });
        else if (message.method === "textDocument/publishDiagnostics") {
          const uri = member(message.params, "uri");
          const items = member(message.params, "diagnostics");
          if (typeof uri === "string" && Array.isArray(items)) {
            this.published.set(uri, { items, at: Date.now() });
          }
        } else if (typeof message.id === "number")
          this.response(message.id, message.result, message.error);
      }
    } catch (error) {
      this.fail(new Error(String(error)));
      void this.dispose().catch((failure: unknown) => this.fail(new Error(String(failure))));
    }
  }
  /** Forgets what was published for `uri`, so the next wait sees only what follows. */
  clearPublished(uri: string) {
    this.published.delete(uri);
  }
  /**
   * Waits at most `waitMs` for the server to publish diagnostics for `uri`, then until it has been
   * quiet for a moment (servers publish a quick syntax pass before the full one). `undefined`
   * when nothing was published in time.
   */
  async awaitPublished(
    uri: string,
    waitMs: number,
    signal: AbortSignal,
  ): Promise<unknown[] | undefined> {
    const deadline = Date.now() + waitMs;
    const quiet = Math.min(150, waitMs);
    for (;;) {
      const now = Date.now();
      const last = this.published.get(uri)?.at;
      if (signal.aborted || now >= deadline || (last !== undefined && now - last >= quiet)) break;
      await new Promise((resume) => setTimeout(resume, Math.min(25, deadline - now)));
    }
    return this.published.get(uri)?.items;
  }
  private response(id: number, value: unknown, error?: string) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (error) pending.reject(new Error(error));
    else pending.resolve(value);
  }
  private fail(error: Error) {
    this.lastError = error.message;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
  send(message: unknown) {
    const body = JSON.stringify(message);
    void this.session
      .write(Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`))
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
    const { promise, resolve: accept, reject: refuse } = Promise.withResolvers<unknown>();
    const cancel = () => {
      finish();
      this.pending.delete(id);
      void this.dispose().then(
        () => refuse(new Error("Cancelled; server terminated")),
        (error: unknown) => refuse(error),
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
        refuse(error);
      },
    });
    signal.addEventListener("abort", cancel, { once: true });
    this.send({ jsonrpc: "2.0", id, method, params });
    return promise;
  }
  async dispose() {
    this.stopped = true;
    const result = await this.session.stop();
    if (result.cleanup.status !== "complete") throw uncertain(result.cleanup);
  }
}
/** Why the server's process group was not confirmed gone, so the failure can be looked into. */
const uncertain = (cleanup: object) =>
  new Error(`Language server cleanup uncertain: ${JSON.stringify(cleanup)}`);
/** Methods that act on a position in a file. */
const POSITIONAL = [
  "definition",
  "references",
  "rename",
  "hover",
  "implementation",
  "type-definition",
  "code-actions",
  "ast-edit",
];
/** Methods whose answer is a WorkspaceEdit checked for freshness before it is returned. */
const EDIT_METHODS = new Set(["rename", "rename-file", "code-actions"]);
const METHODS: Record<string, string> = {
  definition: "textDocument/definition",
  references: "textDocument/references",
  rename: "textDocument/rename",
  hover: "textDocument/hover",
  implementation: "textDocument/implementation",
  "type-definition": "textDocument/typeDefinition",
  symbols: "workspace/symbol",
};
/** What this client can take: pulled and pushed diagnostics, versioned edits, code actions and file renames. */
const CLIENT_CAPABILITIES = {
  textDocument: {
    diagnostic: {},
    publishDiagnostics: {},
    synchronization: { didSave: true },
    hover: { contentFormat: ["markdown", "plaintext"] },
    rename: { prepareSupport: false },
    codeAction: {
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: [
            "",
            "quickfix",
            "refactor",
            "refactor.extract",
            "refactor.inline",
            "refactor.rewrite",
            "source",
            "source.organizeImports",
          ],
        },
      },
      dataSupport: true,
      resolveSupport: { properties: ["edit"] },
    },
  },
  workspace: { workspaceEdit: { documentChanges: true }, fileOperations: { willRename: true } },
};
/** The diagnostics of a report that touch the lines of `range`: the context a code action request carries. */
function overlapping(
  items: unknown,
  range: { start: { line: number }; end: { line: number } } | undefined,
) {
  if (!Array.isArray(items) || !range) return [];
  return items.filter((item) => {
    const at = member(item, "range");
    const first = member(member(at, "start"), "line");
    const last = member(member(at, "end"), "line");
    return (
      typeof first === "number" &&
      typeof last === "number" &&
      first <= range.end.line &&
      last >= range.start.line
    );
  });
}
export class Backend {
  private readonly servers = new Map<string, Server>();
  private readonly starting = new Map<string, Promise<Server>>();
  /** Why a language's server is not running, until it starts again. */
  private readonly failures = new Map<string, string>();
  /** Launches the person agreed to (or listed), so later requests need not ask again. */
  private readonly approved = new Set<string>();
  readonly workspace: string;
  private readonly config: Configuration;
  constructor(
    config: Configuration,
    /** Where the native TypeScript compiler is; a test passes its own. */
    private readonly tsc: () => string | undefined = tscExecutable,
  ) {
    this.config = config;
    this.workspace = realpathSync(config.workspace);
  }
  /**
   * The program to start for `language`: the user's own `servers` entry, a preset they listed, or an
   * installed preset the person agrees to (once per session). Nothing is installed or downloaded.
   */
  private async launchFor(language: string, limits: Limits, ask: LaunchConsent | undefined) {
    const directories = this.directories(limits);
    const project = limits.projectServers
      ? readProjectServers(this.workspace).servers[language]
      : undefined;
    if (project) {
      const command = resolveCommand(project.command, this.workspace, directories);
      if (!command)
        throw new Error(
          `Unavailable: ${PROJECT_FILE} starts \`${project.command}\` for ${language}, which is not installed`,
        );
      // A file in the repository can name any program, so it is asked about like an unlisted preset.
      await this.consent({ language, command, args: project.args }, ask, PROJECT_FILE);
      return {
        command,
        args: project.args,
        env: { PATH: directories.join(delimiter), HOME: homedir() },
      };
    }
    const configured = this.config.servers?.[language];
    if (configured) return { ...configured, env: undefined };
    const preset = presetServer(language, limits.serverPresets, limits.serverPrompt, directories);
    if (!preset) throw new Error(`Unavailable: no external server configured for ${language}`);
    if (!preset.listed)
      await this.consent({ language, command: preset.command, args: preset.args }, ask);
    return preset;
  }
  /** The folders a server program is looked up in: the workspace's own first when `localBinaries` is on. */
  private directories(limits: Limits): string[] {
    return [
      ...(limits.localBinaries ? localDirectories(this.workspace) : []),
      ...searchDirectories(),
    ];
  }
  /** Asks (once per session) before a program the user did not list starts. */
  private async consent(
    server: { language: string; command: string; args: string[] },
    ask: LaunchConsent | undefined,
    source = "serverPresets",
  ) {
    const shown = [server.command, ...server.args].join(" ");
    if (this.approved.has(shown)) return;
    if (!ask)
      throw new Error(
        `Consent required: the ${server.language} language server \`${shown}\` starts only after you agree; use a code tool (it asks)${source === "serverPresets" ? " or list its preset in serverPresets" : ` or remove it from ${source}`}`,
      );
    if (!(await ask(server)))
      throw new Error(
        `Declined: the ${server.language} language server \`${shown}\` was not started`,
      );
    this.approved.add(shown);
  }
  /** The running server for `key`, started (and initialized) by `start` when there is none. */
  private ready(key: string, start: () => Promise<Server>): Promise<Server> {
    const live = this.servers.get(key);
    if (live && !live.ended) return Promise.resolve(live);
    if (live) this.failures.set(key, live.lastError ?? "Language server exited");
    this.servers.delete(key);
    let pending = this.starting.get(key);
    if (!pending) {
      pending = start()
        .then(
          (server) => {
            this.servers.set(key, server);
            this.failures.delete(key);
            return server;
          },
          (error: unknown) => {
            this.failures.set(key, error instanceof Error ? error.message : String(error));
            throw error;
          },
        )
        .finally(() => this.starting.delete(key));
      this.starting.set(key, pending);
    }
    return pending;
  }
  private async startExternal(
    language: string,
    limits: Limits,
    ask: LaunchConsent | undefined,
    signal: AbortSignal,
  ): Promise<Server> {
    const launch = await this.launchFor(language, limits, ask);
    return this.initialized(launch.command, launch.args, launch.env, limits, signal);
  }
  /** TypeScript and JavaScript run on the native compiler's language server; without it the request fails at once. */
  private async startTypescript(limits: Limits, signal: AbortSignal): Promise<Server> {
    const exe = this.tsc();
    if (!exe) throw new Error(TSC_MISSING);
    return this.initialized(exe, ["--lsp", "--stdio"], undefined, limits, signal);
  }
  private async initialized(
    command: string,
    args: string[],
    env: Record<string, string> | undefined,
    limits: Limits,
    signal: AbortSignal,
  ): Promise<Server> {
    const server = new Server({ command, args, workspace: this.workspace, env });
    try {
      const answer = await server.request(
        "initialize",
        {
          processId: process.pid,
          rootUri: pathToFileURL(this.workspace).href,
          capabilities: CLIENT_CAPABILITIES,
        },
        signal,
        limits.requestTimeoutSeconds * 1000,
      );
      server.capabilities = member(answer, "capabilities");
    } catch (error) {
      await server.dispose().catch(() => undefined);
      throw error;
    }
    server.send({ jsonrpc: "2.0", method: "initialized", params: {} });
    return server;
  }
  /** The workspace's TypeScript and JavaScript files (not node_modules), the program of a workspace without a tsconfig.json. */
  private sourceFiles(): string[] {
    return [...walk(this.workspace, { files: 20000 })].filter((path) =>
      /\.[cm]?[jt]sx?$/u.test(path),
    );
  }
  /** The old and new absolute paths of a file rename; the new one must be free and inside the workspace. */
  moveTarget(input: Input): { from: string; to: string } {
    if (!input.file || !input.to) throw new Error("File and to required");
    const from = this.inside(input.file);
    const target = resolve(this.workspace, input.to);
    const parent = this.inside(dirname(target));
    const to = join(parent, basename(target));
    if (existsSync(to)) throw new Error(`${relative(this.workspace, to)} already exists`);
    return { from, to };
  }
  private inside(name: string): string {
    const path = realpathSync(resolve(this.workspace, name));
    const rel = relative(this.workspace, path);
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
      throw new Error("Outside workspace");
    return path;
  }
  async invoke(
    method: string,
    input: Input,
    signal: AbortSignal,
    limits: Limits = DEFAULT_LIMITS,
    ask?: LaunchConsent,
    grammars?: GrammarStore,
  ): Promise<unknown> {
    if (signal.aborted) throw new Error("Cancelled");
    if (method === "servers") return this.serverTable(input, limits);
    if (input.timeout !== undefined) limits = { ...limits, requestTimeoutSeconds: input.timeout };
    // Structural search reads files in-process; no language server is involved.
    if (method === "ast-search") {
      const grammar = treeLanguage(input.language);
      return grammar
        ? treeSearch(
            this.workspace,
            grammar,
            input,
            signal,
            limits,
            grammars ?? { directory: undefined },
          )
        : astSearch(this.workspace, input, signal, limits);
    }
    const file = input.file ? this.inside(input.file) : undefined;
    const language = input.language ?? (file ? languageOfFile(file) : undefined) ?? "typescript";
    // A file's outline is read in-process with the bundled parser, like structural search.
    if (method === "outline") {
      if (!file) throw new Error("File required");
      return outline(file, this.workspace, limits);
    }
    const timeoutMs = limits.requestTimeoutSeconds * 1000;
    const isTypescript = ["typescript", "javascript"].includes(language);
    if (method === "ast-edit")
      throw new Error(
        isTypescript
          ? "Unavailable: refactors such as extract function or constant are not available with TypeScript 7; rename and organize imports still work"
          : "Unavailable: AST refactors support TypeScript/JavaScript only",
      );
    if (!["diagnostics", "symbols"].includes(method) && !file) throw new Error("File required");
    if (
      POSITIONAL.includes(method) &&
      input.position === undefined &&
      input.line === undefined &&
      input.symbol === undefined
    )
      throw new Error("Position required: give line (and symbol) or position");
    // TypeScript 7's language server does not check a whole workspace; the compiler's API does.
    if (method === "diagnostics" && !file && isTypescript) {
      if (!this.tsc()) throw new Error(TSC_MISSING);
      return workspaceDiagnostics(this.workspace, () => this.sourceFiles());
    }
    const key = this.key(language);
    const server = await this.ready(key, () =>
      isTypescript
        ? this.startTypescript(limits, signal)
        : this.startExternal(language, limits, ask, signal),
    );
    const text = file && method !== "rename-file" ? readFileSync(file, "utf8") : undefined;
    const where = text === undefined ? undefined : locate(text, input);
    const uri = file ? pathToFileURL(file).href : undefined;
    // Files stamped at or after this were not seen by the server (only edit-returning methods check).
    const startedAt = EDIT_METHODS.has(method) ? await filesystemNow() : undefined;
    const opened = new Map<string, OpenedDocument>();
    if (file && uri && text !== undefined) {
      const document = server.documents.open(file, text);
      opened.set(file, document);
      server.clearPublished(uri);
      server.send({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: {
          textDocument: {
            uri,
            languageId: lspLanguageId(language),
            version: document.version,
            text,
          },
        },
      });
      // The file is saved content: tell servers that check on save (and push their findings) so.
      server.send({
        jsonrpc: "2.0",
        method: "textDocument/didSave",
        params: { textDocument: { uri }, text },
      });
    }
    // Without a tsconfig.json the server searches only projects of open files: open the workspace's.
    const scanned =
      method === "symbols" && isTypescript && !file && !workspaceConfig(this.workspace)
        ? this.sourceFiles().slice(0, SYMBOL_FILES)
        : [];
    for (const path of scanned) {
      const content = readFileSync(path, "utf8");
      const document = server.documents.open(path, content);
      server.send({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: {
          textDocument: {
            uri: pathToFileURL(path).href,
            languageId: lspLanguageId(languageOfFile(path) ?? language),
            version: document.version,
            text: content,
          },
        },
      });
    }
    try {
      if (method === "diagnostics")
        return await this.diagnostics(server, uri, language, limits, signal);
      const position = where ? { line: where.line, character: where.character } : undefined;
      if (method === "rename-file") {
        const { from, to } = this.moveTarget(input);
        if (
          member(
            member(member(server.capabilities, "workspace"), "fileOperations"),
            "willRename",
          ) === undefined
        )
          return null;
        const edit = await server.request(
          "workspace/willRenameFiles",
          {
            files: [{ oldUri: pathToFileURL(from).href, newUri: pathToFileURL(to).href }],
          },
          signal,
          timeoutMs,
        );
        this.assertFresh(edit, opened, startedAt);
        return edit;
      }
      if (method === "code-actions") {
        const range = where && {
          start: { line: where.line, character: where.character },
          end: { line: where.endLine, character: where.endCharacter },
        };
        const found = await this.diagnostics(server, uri, language, limits, signal).catch(
          () => undefined,
        );
        const codeActions = (context: Record<string, unknown>) =>
          server.request(
            "textDocument/codeAction",
            { textDocument: { uri }, range, context },
            signal,
            timeoutMs,
          );
        const fixes = await codeActions({
          diagnostics: overlapping(member(found, "items"), range),
        });
        // The TypeScript server lists source actions only when they are asked for by kind.
        const organize = isTypescript
          ? await codeActions({ diagnostics: [], only: ["source.organizeImports"] })
          : [];
        const actions = [fixes, organize].flatMap((list) => (Array.isArray(list) ? list : []));
        if (input.choose === undefined) return actions;
        const chosen = await this.resolveAction(server, actions, input.choose, signal, timeoutMs);
        this.assertFresh(chosen.edit, opened, startedAt);
        return chosen;
      }
      const requestMethod = METHODS[method];
      if (!requestMethod) throw new Error("Unsupported request");
      const result = await server.request(
        requestMethod,
        {
          ...(uri ? { textDocument: { uri }, ...(position ? { position } : {}) } : {}),
          query: input.query ?? "",
          newName: input.name,
          context: { includeDeclaration: true },
        },
        signal,
        timeoutMs,
      );
      if (method === "rename") this.assertFresh(result, opened, startedAt);
      return result;
    } finally {
      if (!server.ended)
        for (const path of scanned)
          server.send({
            jsonrpc: "2.0",
            method: "textDocument/didClose",
            params: { textDocument: { uri: pathToFileURL(path).href } },
          });
      if (uri && opened.size > 0 && !server.ended)
        server.send({
          jsonrpc: "2.0",
          method: "textDocument/didClose",
          params: { textDocument: { uri } },
        });
    }
  }
  /**
   * A file's diagnostics as one `{items}` report: pulled from a server that answers
   * `textDocument/diagnostic`, otherwise what a push-only server publishes within
   * `diagnosticsPushWaitMs` of the open and save.
   */
  private async diagnostics(
    server: Server,
    uri: string | undefined,
    language: string,
    limits: Limits,
    signal: AbortSignal,
  ): Promise<unknown> {
    if (server.pullsDiagnostics && (uri || server.pullsWorkspaceDiagnostics))
      return server.request(
        uri ? "textDocument/diagnostic" : "workspace/diagnostic",
        { ...(uri ? { textDocument: { uri } } : {}), previousResultIds: [] },
        signal,
        limits.requestTimeoutSeconds * 1000,
      );
    if (!uri)
      throw new Error(
        `Unavailable: the ${language} server checks named files only; name the file or files`,
      );
    const items = await server.awaitPublished(uri, limits.diagnosticsPushWaitMs, signal);
    if (signal.aborted) throw new Error("Cancelled");
    if (!items)
      throw new Error(
        `Unavailable: the ${language} server published no diagnostics within ${String(limits.diagnosticsPushWaitMs)} ms (diagnosticsPushWaitMs)`,
      );
    return { kind: "full", items };
  }
  /** The code action `choose` names (its listing number or its title), with the edit it makes. */
  private async resolveAction(
    server: Server,
    actions: unknown,
    choose: string,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<{ title: string; edit: unknown }> {
    const all = (Array.isArray(actions) ? actions : []).filter(
      (item) => typeof member(item, "title") === "string" && member(item, "disabled") === undefined,
    );
    const title = (item: unknown) => String(member(item, "title"));
    const wanted = choose.trim();
    const exact = all.filter((item) => title(item) === wanted);
    const partial = all.filter((item) => title(item).toLowerCase().includes(wanted.toLowerCase()));
    let pick: unknown;
    if (/^\d+$/u.test(wanted)) pick = all[Number(wanted) - 1];
    else if (exact.length === 1) pick = exact[0];
    else if (partial.length === 1) pick = partial[0];
    else if (partial.length > 1)
      throw new Error(
        `"${wanted}" matches ${String(partial.length)} code actions (${partial.map(title).join("; ")}); choose by number or full title`,
      );
    if (!pick) throw new Error(`No code action matches "${wanted}"; list them with code.actions`);
    let action: unknown = pick;
    if (member(action, "edit") === undefined && member(action, "data") !== undefined)
      action = await server.request("codeAction/resolve", action, signal, timeoutMs);
    const edit = member(action, "edit");
    if (edit === undefined || edit === null)
      throw new Error(
        `Unsupported: "${title(pick)}" runs a server command and makes no edit this package can apply`,
      );
    return { title: title(pick), edit };
  }
  /**
   * A server's WorkspaceEdit is valid only for the document versions it was computed against.
   * Open documents must be echoed at the version we sent and still match the sent content;
   * documents the server read itself must not have been modified since the request began.
   */
  private assertFresh(
    edit: unknown,
    opened: Map<string, OpenedDocument>,
    startedAt: number | undefined,
  ) {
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
          : changedSince(file, startedAt);
      } catch {
        stale = true;
      }
      if (stale)
        throw new Error(`Stale: ${label} changed while the request was in flight; request again`);
    }
  }
  /** `status` or (with `action: "reload"`) a restart of one language's server or all of them, as a table. */
  private async serverTable(input: Input, limits: Limits): Promise<unknown> {
    const wanted = input.language === undefined ? undefined : this.key(input.language);
    if (input.action === "reload") {
      await Promise.allSettled(
        [...this.starting].filter(([key]) => !wanted || key === wanted).map(([, start]) => start),
      );
      for (const [key, server] of this.servers)
        if (!wanted || key === wanted) {
          this.servers.delete(key);
          await server.dispose().catch(() => undefined);
        }
      for (const key of this.failures.keys())
        if (!wanted || key === wanted) this.failures.delete(key);
    }
    return serverTable({
      servers: this.servers,
      starting: this.starting,
      failures: this.failures,
      directories: this.directories(limits),
      root: this.workspace,
      wanted,
      restarted: input.action === "reload",
    });
  }
  /** The server key a language is stored under (TypeScript and JavaScript share one). */
  private key(language: string): string {
    return ["typescript", "javascript"].includes(language) ? "typescript" : language;
  }
  async dispose() {
    await Promise.allSettled(this.starting.values());
    await Promise.all([...this.servers.values()].map((server) => server.dispose()));
    this.servers.clear();
  }
}
