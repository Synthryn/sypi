/**
 * sypi-code-intel — LSP as one tool (all behaviors are ops on `code_intel`).
 * Language servers load dynamically per language (TS/JS built in; Python/Rust/Go
 * and others on demand), resolved from the file extension and configurable via
 * the `codeIntel.servers` profile block. Each op is gated on the server's
 * negotiated capabilities. The backend is injectable for testing without a
 * running server.
 */
import { spawn } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { type ConfigCoercers, readExtConfig, resolveProfile } from "../../core/profile.ts";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import {
  applyWorkspaceEdit,
  editsByUri,
  type FileIO,
  formatLocation,
  type Location,
  pathToUri,
  type Position,
  type Range,
  uriToPath,
  type WorkspaceEdit,
} from "./edits.ts";
import {
  type CodeAction,
  type Diagnostic,
  formatDiagnostic,
  formatHover,
  formatInlayLabel,
  type Hover,
  type InlayHint,
  LspClient,
  toLocationArray,
  type Transport,
  type WorkspaceSymbol,
} from "./client.ts";

const DIAGNOSTICS_TIMEOUT_MS = 3000;

export interface DiagnosticsResult {
  uri: string;
  items: Diagnostic[];
}

/** How many sites/files a rename would touch — computed without writing. */
export interface RenamePreview {
  files: number;
  sites: number;
  paths: string[];
}

/** Outcome of applying a code action: which files changed (empty if none). */
export interface CodeActionResult {
  title: string;
  changed: string[];
  applied: boolean;
}

/** What the tool needs; real impl spawns a server, tests inject a fake. */
export interface CodeIntelBackend {
  diagnostics(path: string): Promise<DiagnosticsResult>;
  pullDiagnostics(path: string): Promise<DiagnosticsResult>;
  rename(path: string, position: Position, newName: string): Promise<string[]>;
  renamePreview(path: string, position: Position, newName: string): Promise<RenamePreview>;
  definitions(path: string, position: Position): Promise<Location[]>;
  references(path: string, position: Position): Promise<Location[]>;
  hover(path: string, position: Position): Promise<Hover | null>;
  codeActions(path: string, range: Range): Promise<CodeAction[]>;
  applyCodeAction(path: string, range: Range, index: number): Promise<CodeActionResult>;
  workspaceSymbols(query: string, path: string): Promise<WorkspaceSymbol[]>;
  inlayHints(path: string, range?: Range): Promise<InlayHint[]>;
  dispose(): void;
}

export interface LanguageServer {
  /** Pool key: files sharing a key share one server process (e.g. TS + JS). */
  key: string;
  command: string;
  args: string[];
  languageId: string;
}

interface ServerSpec {
  key: string;
  languageId: string;
  command: string;
  args: string[];
  /**
   * Profile key this server reads its launch command from
   * (`profile.codeIntel.servers[<lang>]`). TS and JS share one (`typescript`),
   * matching their shared server + env var.
   */
  lang: string;
  /** Env var overriding the command (so a user can point at their own binary). */
  env?: string;
}

/**
 * Built-in servers, resolved on demand from a file's extension. TS/JS is the
 * baseline; the rest attach only when a matching file is touched, so a non-TS
 * repo isn't boxed out yet nothing beyond the TS server is required to be present.
 */
const BUILTIN_SERVERS: Array<{ extensions: string[]; spec: ServerSpec }> = [
  {
    extensions: [".ts", ".tsx", ".mts", ".cts"],
    spec: {
      key: "typescript",
      languageId: "typescript",
      lang: "typescript",
      command: "typescript-language-server",
      args: ["--stdio"],
      env: "SYPI_TS_LSP",
    },
  },
  {
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    spec: {
      key: "typescript",
      languageId: "javascript",
      lang: "typescript",
      command: "typescript-language-server",
      args: ["--stdio"],
      env: "SYPI_TS_LSP",
    },
  },
  {
    extensions: [".py", ".pyi"],
    spec: {
      key: "pyright",
      languageId: "python",
      lang: "python",
      command: "pyright-langserver",
      args: ["--stdio"],
      env: "SYPI_PY_LSP",
    },
  },
  {
    extensions: [".rs"],
    spec: {
      key: "rust-analyzer",
      languageId: "rust",
      lang: "rust",
      command: "rust-analyzer",
      args: [],
      env: "SYPI_RUST_LSP",
    },
  },
  {
    extensions: [".go"],
    spec: {
      key: "gopls",
      languageId: "go",
      lang: "go",
      command: "gopls",
      args: [],
      env: "SYPI_GO_LSP",
    },
  },
];

interface ServerOverride {
  command: string;
  args?: string[];
  languageId?: string;
  key?: string;
}

/**
 * Parse SYPI_LSP_SERVERS — a JSON map of `{ ".ext": { command, args?,
 * languageId?, key? } }` — so any language server can be wired without a code
 * change. Malformed entries are skipped rather than trusted.
 */
function parseOverrides(raw: string | undefined): Record<string, ServerOverride> {
  if (raw === undefined || raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const out: Record<string, ServerOverride> = {};
  for (const [ext, value] of Object.entries(parsed)) {
    if (typeof value !== "object" || value === null) continue;
    const record = value as Record<string, unknown>;
    const command = record["command"];
    if (typeof command !== "string" || command === "") continue;
    const override: ServerOverride = { command };
    const args = record["args"];
    if (Array.isArray(args) && args.every((arg): arg is string => typeof arg === "string")) {
      override.args = args;
    }
    const languageId = record["languageId"];
    if (typeof languageId === "string") override.languageId = languageId;
    const key = record["key"];
    if (typeof key === "string") override.key = key;
    out[ext.startsWith(".") ? ext : `.${ext}`] = override;
  }
  return out;
}

function extensionOf(path: string): string {
  const slash = path.lastIndexOf("/");
  const base = slash === -1 ? path : path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot);
}

/**
 * The `codeIntel` profile block. `servers` maps a language name (built-ins:
 * `typescript` — covers JS too — `python`, `rust`, `go`) or a bare file
 * extension (`.vue`, for a language without a built-in) to a launch command
 * string (`"cmd --arg"`, split on whitespace).
 */
interface CodeIntelConfig {
  servers: Record<string, string>;
}

const CODE_INTEL_DEFAULTS: CodeIntelConfig = { servers: {} };

/** Accept only a plain map of non-empty string → non-empty string; else reject (→ warn + default). */
function coerceServers(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string" || value === "") return undefined;
    out[key] = value;
  }
  return out;
}

const CODE_INTEL_COERCERS: ConfigCoercers<CodeIntelConfig> = { servers: coerceServers };

/**
 * Coerce a raw `codeIntel` profile block into the typed config. `onBadKey`
 * surfaces a one-shot warning for a malformed `servers` value; never throws,
 * falling back to an empty map on a missing or invalid block.
 */
export function resolveCodeIntelConfig(
  block: unknown,
  onBadKey?: (message: string, key: string) => void,
): CodeIntelConfig {
  return readExtConfig(block, CODE_INTEL_COERCERS, CODE_INTEL_DEFAULTS, {
    scope: "codeIntel",
    ...(onBadKey !== undefined ? { onBadKey } : {}),
  });
}

/** Read + resolve the active profile's `codeIntel` block for a workspace root. */
function readCodeIntelConfig(
  root: string,
  projectTrusted = false,
  onBadKey?: (message: string, key: string) => void,
): CodeIntelConfig {
  const profile = resolveProfile(root, projectTrusted);
  const block: unknown =
    profile === undefined
      ? undefined
      : (profile as unknown as Record<string, unknown>)["codeIntel"];
  return resolveCodeIntelConfig(block, onBadKey);
}

/** Split a launch command string into command + args; undefined if it has no command. */
function parseCommandString(value: string): { command: string; args: string[] } | undefined {
  const parts = value.trim().split(/\s+/);
  const command = parts[0];
  if (command === undefined || command === "") return undefined;
  return { command, args: parts.slice(1) };
}

/**
 * Resolve the language server for a file. Precedence, high to low: the
 * `SYPI_LSP_SERVERS` env registry → per-language env var → the profile
 * `servers` launch command → the built-in default.
 */
export function serverFor(
  path: string,
  servers: Record<string, string>,
): LanguageServer | undefined {
  const ext = extensionOf(path);
  if (ext === "") return undefined;
  const override = parseOverrides(process.env["SYPI_LSP_SERVERS"])[ext];
  if (override !== undefined) {
    return {
      key: override.key ?? override.command,
      command: override.command,
      args: override.args ?? [],
      languageId: override.languageId ?? "plaintext",
    };
  }
  const builtin = BUILTIN_SERVERS.find((entry) => entry.extensions.includes(ext));
  if (builtin !== undefined) {
    const { spec } = builtin;
    let command = spec.command;
    let args = spec.args;
    const profileCommand = servers[spec.lang];
    if (profileCommand !== undefined) {
      const parsed = parseCommandString(profileCommand);
      if (parsed !== undefined) {
        command = parsed.command;
        args = parsed.args;
      }
    }
    // The per-language env var still overrides the binary only (args are kept),
    // so existing SYPI_*_LSP setups behave exactly as before.
    const envCommand = spec.env !== undefined ? process.env[spec.env] : undefined;
    if (envCommand !== undefined) command = envCommand;
    return { key: spec.key, command, args, languageId: spec.languageId };
  }
  const custom = servers[ext];
  if (custom !== undefined) {
    const parsed = parseCommandString(custom);
    if (parsed !== undefined) {
      return {
        key: parsed.command,
        command: parsed.command,
        args: parsed.args,
        languageId: "plaintext",
      };
    }
  }
  return undefined;
}

function resolvesCodeActions(capability: unknown): boolean {
  return (
    typeof capability === "object" &&
    capability !== null &&
    "resolveProvider" in capability &&
    (capability as { resolveProvider?: unknown }).resolveProvider === true
  );
}

// stdio errors (e.g. EPIPE after the server dies) are reported via the child's
// own error/exit handlers; swallow the duplicates so an unhandled stream
// "error" can't crash the host process.
function ignoreStreamError(): void {}

function spawnTransport(command: string, args: string[], cwd: string): Transport {
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let disposed = false;
  let failed: Error | undefined;
  let onError: ((error: Error) => void) | undefined;
  const failTransport = (error: Error): void => {
    if (disposed || failed !== undefined) return;
    failed = error;
    onError?.(error);
  };
  child.on("error", (error) => {
    const notFound = "code" in error && error.code === "ENOENT";
    failTransport(
      notFound
        ? new Error(
            `code_intel: ${command} not found — install it ` +
              `(npm i -g typescript-language-server typescript) or set SYPI_TS_LSP`,
          )
        : error,
    );
  });
  child.on("exit", (code, signal) => {
    failTransport(
      new Error(`code_intel: ${command} exited unexpectedly (${signal ?? `code ${code ?? "?"}`})`),
    );
  });
  child.stdin?.on("error", ignoreStreamError);
  child.stdout?.on("error", ignoreStreamError);
  return {
    send: (data) => {
      if (disposed || failed !== undefined) return;
      child.stdin?.write(data);
    },
    onData: (handler) => {
      child.stdout?.on("data", handler);
    },
    onError: (handler) => {
      onError = handler;
      if (failed !== undefined) handler(failed);
    },
    dispose: () => {
      disposed = true;
      child.kill();
    },
  };
}

const realIO: FileIO = {
  realpath: (path) => realpathSync(path),
  read: (path) => readFileSync(path, "utf8"),
  write: (path, content) => {
    writeFileSync(path, content);
  },
};

/**
 * Default backend: language servers spawned lazily per workspace root, one
 * process per server key. A file's server is resolved from its extension, so
 * a TS file and a Python file in the same root each attach their own server.
 */
export class SpawnBackend implements CodeIntelBackend {
  private readonly clients = new Map<string, Promise<LspClient>>();
  private readonly live = new Map<string, LspClient>();
  private readonly opened = new Set<string>();

  constructor(
    private readonly root: string,
    private readonly connect: (server: LanguageServer, root: string) => Transport = (s, r) =>
      spawnTransport(s.command, s.args, r),
    private readonly io: FileIO = realIO,
    private readonly projectTrusted = false,
  ) {}

  /** Launch commands from the active profile's `codeIntel.servers` (empty if unset/invalid). */
  private configuredServers(): Record<string, string> {
    return readCodeIntelConfig(this.root, this.projectTrusted).servers;
  }

  private ensureClient(server: LanguageServer): Promise<LspClient> {
    const existing = this.clients.get(server.key);
    if (existing !== undefined) return existing;
    let created: LspClient | undefined;
    const initializing = (async (): Promise<LspClient> => {
      const client = new LspClient(
        this.connect(server, this.root),
        (edit) => applyWorkspaceEdit(edit, this.root, this.io).length > 0,
      );
      created = client;
      await client.initialize(pathToUri(this.root));
      this.live.set(server.key, client);
      // A later transport crash/exit must evict this entry so the next op
      // re-spawns a fresh server instead of reusing a dead client.
      client.onFailure(() => {
        this.evict(server.key, ready);
      });
      return client;
    })();
    const ready = initializing.catch((error: unknown) => {
      created?.dispose();
      this.clients.delete(server.key);
      throw error;
    });
    this.clients.set(server.key, ready);
    return ready;
  }

  /** Drop a crashed server's client so the next op re-spawns a fresh one. */
  private evict(key: string, ready: Promise<LspClient>): void {
    // Only if this exact promise is still cached — a concurrent re-spawn may
    // already have replaced it, and that fresh entry must survive.
    if (this.clients.get(key) === ready) this.clients.delete(key);
    this.live.delete(key);
    // Forget documents opened on the dead server so the fresh one re-opens them
    // (deleting the current entry during Set iteration is safe — no skips).
    const servers = this.configuredServers();
    for (const uri of this.opened) {
      if (serverFor(uriToPath(uri), servers)?.key === key) this.opened.delete(uri);
    }
  }

  private clientFor(path: string): Promise<LspClient> {
    const server = serverFor(path, this.configuredServers());
    if (server === undefined) throw new Error(`no language server for ${path}`);
    return this.ensureClient(server);
  }

  private async open(path: string): Promise<{ client: LspClient; uri: string }> {
    const server = serverFor(path, this.configuredServers());
    if (server === undefined) throw new Error(`no language server for ${path}`);
    const client = await this.ensureClient(server);
    const uri = pathToUri(path);
    if (!this.opened.has(uri)) {
      client.didOpen(uri, server.languageId, this.io.read(path));
      this.opened.add(uri);
    }
    return { client, uri };
  }

  private fullRange(path: string): Range {
    const lines = this.io.read(path).split("\n");
    const last = lines.length - 1;
    return {
      start: { line: 0, character: 0 },
      end: { line: last, character: (lines[last] ?? "").length },
    };
  }

  /** Diagnostics for a URI to seed code-action context: cached push, else pulled. */
  private async diagnosticsContext(client: LspClient, uri: string): Promise<Diagnostic[]> {
    const cached = client.getDiagnostics(uri);
    if (cached.length > 0) return cached;
    if (client.supports("diagnosticProvider")) {
      const report = await client.pullDiagnostics(uri);
      return report?.items ?? [];
    }
    return cached;
  }

  async diagnostics(path: string): Promise<DiagnosticsResult> {
    const { client, uri } = await this.open(path);
    return { uri, items: await client.waitForDiagnostics(uri, DIAGNOSTICS_TIMEOUT_MS) };
  }

  async pullDiagnostics(path: string): Promise<DiagnosticsResult> {
    const { client, uri } = await this.open(path);
    if (!client.supports("diagnosticProvider")) {
      throw new Error("server does not support pull diagnostics (diagnosticProvider)");
    }
    const report = await client.pullDiagnostics(uri);
    return { uri, items: report?.items ?? [] };
  }

  private async renameEdit(
    path: string,
    position: Position,
    newName: string,
  ): Promise<WorkspaceEdit | null> {
    const { client, uri } = await this.open(path);
    return (await client.rename(uri, position, newName)) as WorkspaceEdit | null;
  }

  async rename(path: string, position: Position, newName: string): Promise<string[]> {
    const edit = await this.renameEdit(path, position, newName);
    if (edit === null) return [];
    return applyWorkspaceEdit(edit, this.root, this.io);
  }

  async renamePreview(path: string, position: Position, newName: string): Promise<RenamePreview> {
    const edit = await this.renameEdit(path, position, newName);
    if (edit === null) return { files: 0, sites: 0, paths: [] };
    const byUri = editsByUri(edit);
    let sites = 0;
    for (const edits of byUri.values()) sites += edits.length;
    const paths = [...byUri.keys()].map(uriToPath).toSorted();
    return { files: paths.length, sites, paths };
  }

  async definitions(path: string, position: Position): Promise<Location[]> {
    const { client, uri } = await this.open(path);
    return toLocationArray(await client.definition(uri, position));
  }

  async references(path: string, position: Position): Promise<Location[]> {
    const { client, uri } = await this.open(path);
    return (await client.references(uri, position)) ?? [];
  }

  async hover(path: string, position: Position): Promise<Hover | null> {
    const { client, uri } = await this.open(path);
    if (!client.supports("hoverProvider")) {
      throw new Error("server does not support hover (hoverProvider)");
    }
    return client.hover(uri, position);
  }

  async codeActions(path: string, range: Range): Promise<CodeAction[]> {
    const { client, uri } = await this.open(path);
    if (!client.supports("codeActionProvider")) {
      throw new Error("server does not support code actions (codeActionProvider)");
    }
    const context = await this.diagnosticsContext(client, uri);
    return (await client.codeActions(uri, range, context)) ?? [];
  }

  async applyCodeAction(path: string, range: Range, index: number): Promise<CodeActionResult> {
    const { client, uri } = await this.open(path);
    if (!client.supports("codeActionProvider")) {
      throw new Error("server does not support code actions (codeActionProvider)");
    }
    const context = await this.diagnosticsContext(client, uri);
    const actions = (await client.codeActions(uri, range, context)) ?? [];
    const chosen = actions[index];
    if (chosen === undefined) {
      throw new Error(`no code action at index ${index + 1} (${actions.length} available)`);
    }
    let action = chosen;
    if (action.edit === undefined && resolvesCodeActions(client.capability("codeActionProvider"))) {
      action = await client.resolveCodeAction(action);
    }
    if (action.edit === undefined) {
      return { title: action.title, changed: [], applied: false };
    }
    const changed = applyWorkspaceEdit(action.edit, this.root, this.io);
    return {
      title: action.title,
      changed,
      applied: changed.length > 0,
    };
  }

  async workspaceSymbols(query: string, path: string): Promise<WorkspaceSymbol[]> {
    const client = await this.clientFor(path);
    if (!client.supports("workspaceSymbolProvider")) {
      throw new Error("server does not support workspace symbols (workspaceSymbolProvider)");
    }
    return (await client.workspaceSymbols(query)) ?? [];
  }

  async inlayHints(path: string, range?: Range): Promise<InlayHint[]> {
    const { client, uri } = await this.open(path);
    if (!client.supports("inlayHintProvider")) {
      throw new Error("server does not support inlay hints (inlayHintProvider)");
    }
    return (await client.inlayHints(uri, range ?? this.fullRange(path))) ?? [];
  }

  dispose(): void {
    for (const client of this.live.values()) client.dispose();
  }
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("rename"),
      Type.Literal("rename-preview"),
      Type.Literal("diagnostics"),
      Type.Literal("pull-diagnostics"),
      Type.Literal("defs"),
      Type.Literal("refs"),
      Type.Literal("hover"),
      Type.Literal("code-actions"),
      Type.Literal("symbols"),
      Type.Literal("inlay-hints"),
    ],
    {
      description:
        "rename · rename-preview (count sites first) · diagnostics (pushed) · " +
        "pull-diagnostics (on demand) · defs · refs · hover · code-actions · " +
        "symbols (project-wide) · inlay-hints",
    },
  ),
  path: Type.String({
    description: "File path (absolute or relative to cwd); also selects the language server",
  }),
  line: Type.Optional(Type.Number({ description: "0-based line (position ops / range start)" })),
  character: Type.Optional(
    Type.Number({ description: "0-based column (position ops / range start)" }),
  ),
  endLine: Type.Optional(
    Type.Number({ description: "0-based end line (code-actions/inlay-hints range)" }),
  ),
  endCharacter: Type.Optional(
    Type.Number({ description: "0-based end column (code-actions/inlay-hints range)" }),
  ),
  newName: Type.Optional(Type.String({ description: "New identifier (op:rename/rename-preview)" })),
  query: Type.Optional(Type.String({ description: "Fuzzy symbol query (op:symbols)" })),
  actionIndex: Type.Optional(
    Type.Number({ description: "1-based action to apply (op:code-actions); omit to list" }),
  ),
});

interface CodeIntelDetails {
  op: string;
  count: number;
}

function ok(
  text: string,
  op: string,
  count: number,
): {
  content: Array<{ type: "text"; text: string }>;
  details: CodeIntelDetails;
} {
  return { content: [{ type: "text", text }], details: { op, count } };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

// LSP SymbolKind → label (common kinds; others render as "symbol").
const SYMBOL_KIND: Record<number, string> = {
  2: "module",
  3: "namespace",
  5: "class",
  6: "method",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  23: "struct",
  26: "type",
};

function formatSymbol(symbol: WorkspaceSymbol): string {
  const kind = SYMBOL_KIND[symbol.kind] ?? "symbol";
  const container =
    symbol.containerName !== undefined && symbol.containerName !== ""
      ? ` (${symbol.containerName})`
      : "";
  return `${kind} ${symbol.name}${container}  ${formatLocation(symbol.location)}`;
}

function formatHint(hint: InlayHint): string {
  return `${hint.position.line + 1}:${hint.position.character + 1}  ${formatInlayLabel(hint.label)}`;
}

/** An explicit code-actions/inlay range, only when both endpoints are given. */
function explicitRange(params: {
  line?: number;
  character?: number;
  endLine?: number;
  endCharacter?: number;
}): Range | undefined {
  if (params.line === undefined || params.endLine === undefined) return undefined;
  return {
    start: { line: params.line, character: params.character ?? 0 },
    end: { line: params.endLine, character: params.endCharacter ?? 0 },
  };
}

/** Wire the `code_intel` tool, resolving a backend per workspace root. */
export function registerCodeIntel(
  pi: ExtensionAPI,
  makeBackend: (root: string, projectTrusted: boolean) => CodeIntelBackend,
): void {
  const backends = new Map<string, CodeIntelBackend>();
  const backendFor = (root: string, projectTrusted: boolean): CodeIntelBackend => {
    const key = `${root}\u0000${projectTrusted ? "trusted" : "untrusted"}`;
    const existing = backends.get(key);
    if (existing !== undefined) return existing;
    const created = makeBackend(root, projectTrusted);
    backends.set(key, created);
    return created;
  };

  pi.registerTool({
    ...toolCardRenderers(
      "code_intel",
      genericToolCard({
        // header target: the op plus its newName/query/path, e.g. `rename foo`
        target: (args: unknown): string => {
          const op = strArg(args, "op") ?? "";
          const detail =
            strArg(args, "newName") ?? strArg(args, "query") ?? strArg(args, "path") ?? "";
          return op !== "" && detail !== "" ? `${op} ${detail}` : op || detail;
        },
      }),
    ),
    name: "code_intel",
    label: "Code Intel",
    description:
      "Language-server intelligence over a per-language server (TS/JS built in; " +
      "Python/Rust/Go and others attach on demand). op:rename renames a symbol " +
      "and propagates the edit across files (imports included); op:rename-preview " +
      "counts the sites a rename would touch without writing; op:diagnostics reads " +
      "pushed errors/warnings and op:pull-diagnostics fetches them on demand; " +
      "op:defs/op:refs locate a symbol; op:hover shows type/doc at a position; " +
      "op:code-actions lists server quick-fixes (pass actionIndex to apply one); " +
      "op:symbols fuzzy-searches project-wide (query); op:inlay-hints returns type/" +
      "parameter hints for a range (whole file by default). line/character are 0-based.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      // Surface a one-shot warning if the profile's `codeIntel.servers` block is
      // malformed; the backend independently falls back to env/defaults. `ctx` is
      // only here, so the warning is raised here rather than deep in the backend.
      const projectTrusted = ctx.isProjectTrusted();
      readCodeIntelConfig(ctx.cwd, projectTrusted, (message) => {
        ctx.ui.notify(message, "warning");
      });
      const path = isAbsolute(params.path) ? params.path : join(ctx.cwd, params.path);
      const backend = backendFor(ctx.cwd, projectTrusted);
      try {
        if (params.op === "diagnostics" || params.op === "pull-diagnostics") {
          const result =
            params.op === "diagnostics"
              ? await backend.diagnostics(path)
              : await backend.pullDiagnostics(path);
          const body =
            result.items.length === 0
              ? "no diagnostics"
              : result.items.map((d) => formatDiagnostic(uriToPath(result.uri), d)).join("\n");
          return ok(body, params.op, result.items.length);
        }
        if (params.op === "symbols") {
          if (params.query === undefined || params.query === "") {
            return fail("op:symbols requires query");
          }
          const symbols = await backend.workspaceSymbols(params.query, path);
          const body = symbols.length === 0 ? "no symbols" : symbols.map(formatSymbol).join("\n");
          return ok(body, "symbols", symbols.length);
        }
        if (params.op === "inlay-hints") {
          const hints = await backend.inlayHints(path, explicitRange(params));
          const body = hints.length === 0 ? "no inlay hints" : hints.map(formatHint).join("\n");
          return ok(body, "inlay-hints", hints.length);
        }
        if (params.line === undefined || params.character === undefined) {
          return fail(`op:${params.op} requires line and character`);
        }
        const position: Position = { line: params.line, character: params.character };
        if (params.op === "rename" || params.op === "rename-preview") {
          if (params.newName === undefined || params.newName === "") {
            return fail(`op:${params.op} requires newName`);
          }
          if (params.op === "rename-preview") {
            const preview = await backend.renamePreview(path, position, params.newName);
            const body =
              preview.files === 0
                ? "rename would produce no edits"
                : `rename would touch ${preview.sites} site(s) across ${preview.files} file(s):\n${preview.paths.join(
                    "\n",
                  )}`;
            return ok(body, "rename-preview", preview.sites);
          }
          const changed = await backend.rename(path, position, params.newName);
          const body =
            changed.length === 0
              ? "rename produced no edits"
              : `renamed across ${changed.length} file(s):\n${changed.join("\n")}`;
          return ok(body, "rename", changed.length);
        }
        if (params.op === "hover") {
          const hover = await backend.hover(path, position);
          const text = hover === null ? "" : formatHover(hover);
          return ok(text === "" ? "no hover info" : text, "hover", text === "" ? 0 : 1);
        }
        if (params.op === "code-actions") {
          const range: Range = {
            start: position,
            end: {
              line: params.endLine ?? position.line,
              character: params.endCharacter ?? position.character,
            },
          };
          if (params.actionIndex === undefined) {
            const actions = await backend.codeActions(path, range);
            const body =
              actions.length === 0
                ? "no code actions"
                : actions.map((a, i) => `${i + 1}. ${a.title}`).join("\n");
            return ok(body, "code-actions", actions.length);
          }
          const result = await backend.applyCodeAction(path, range, params.actionIndex - 1);
          const body = result.applied
            ? `applied "${result.title}" across ${result.changed.length} file(s):\n${result.changed.join(
                "\n",
              )}`
            : `"${result.title}" has no direct edit to apply (command-only action)`;
          return ok(body, "code-actions", result.changed.length);
        }
        if (params.op === "defs" || params.op === "refs") {
          const locations =
            params.op === "defs"
              ? await backend.definitions(path, position)
              : await backend.references(path, position);
          const body =
            locations.length === 0
              ? `no ${params.op}`
              : locations.map((l) => formatLocation(l)).join("\n");
          return ok(body, params.op, locations.length);
        }
        // An op added to the union without a branch must fail loudly here.
        const never: never = params.op;
        return fail(`unknown op: ${String(never)}`);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerCodeIntel(
    pi,
    (root, projectTrusted) => new SpawnBackend(root, undefined, undefined, projectTrusted),
  );
}
