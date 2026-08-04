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
import {
  applyWorkspaceEdit,
  editsByUri,
  type FileIO,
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
  type Hover,
  type InlayHint,
  LspClient,
  toLocationArray,
  type Transport,
  type WorkspaceSymbol,
} from "./client.ts";
import { serverFor } from "./servers.ts";
import type { LanguageServer } from "./servers.ts";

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
  private readonly root: string;
  private readonly connect: (server: LanguageServer, root: string) => Transport;
  private readonly io: FileIO;
  private readonly servers: Record<string, string>;

  constructor(
    root: string,
    connect: (server: LanguageServer, root: string) => Transport = (server, workspace) =>
      spawnTransport(server.command, server.args, workspace),
    io: FileIO = realIO,
    servers: Record<string, string> = {},
  ) {
    this.root = root;
    this.connect = connect;
    this.io = io;
    this.servers = servers;
  }

  /** Launch commands from host-resolved `codeIntel.servers` settings. */
  private configuredServers(): Record<string, string> {
    return this.servers;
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
