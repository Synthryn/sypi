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
import { applyWorkspaceEdit, editsByUri, pathToUri, uriToPath } from "./edits.js";
import { LspClient, toLocationArray } from "./client.js";
import { serverFor } from "./servers.js";
const DIAGNOSTICS_TIMEOUT_MS = 3000;
function resolvesCodeActions(capability) {
  return (
    typeof capability === "object" &&
    capability !== null &&
    "resolveProvider" in capability &&
    capability.resolveProvider === true
  );
}
// stdio errors (e.g. EPIPE after the server dies) are reported via the child's
// own error/exit handlers; swallow the duplicates so an unhandled stream
// "error" can't crash the host process.
function ignoreStreamError() {}
function spawnTransport(command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let disposed = false;
  let failed;
  let onError;
  const failTransport = (error) => {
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
const realIO = {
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
export class SpawnBackend {
  clients = new Map();
  live = new Map();
  opened = new Set();
  root;
  connect;
  io;
  servers;
  constructor(
    root,
    connect = (server, workspace) => spawnTransport(server.command, server.args, workspace),
    io = realIO,
    servers = {},
  ) {
    this.root = root;
    this.connect = connect;
    this.io = io;
    this.servers = servers;
  }
  /** Launch commands from host-resolved `codeIntel.servers` settings. */
  configuredServers() {
    return this.servers;
  }
  ensureClient(server) {
    const existing = this.clients.get(server.key);
    if (existing !== undefined) return existing;
    let created;
    const initializing = (async () => {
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
    const ready = initializing.catch((error) => {
      created?.dispose();
      this.clients.delete(server.key);
      throw error;
    });
    this.clients.set(server.key, ready);
    return ready;
  }
  /** Drop a crashed server's client so the next op re-spawns a fresh one. */
  evict(key, ready) {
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
  clientFor(path) {
    const server = serverFor(path, this.configuredServers());
    if (server === undefined) throw new Error(`no language server for ${path}`);
    return this.ensureClient(server);
  }
  async open(path) {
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
  fullRange(path) {
    const lines = this.io.read(path).split("\n");
    const last = lines.length - 1;
    return {
      start: { line: 0, character: 0 },
      end: { line: last, character: (lines[last] ?? "").length },
    };
  }
  /** Diagnostics for a URI to seed code-action context: cached push, else pulled. */
  async diagnosticsContext(client, uri) {
    const cached = client.getDiagnostics(uri);
    if (cached.length > 0) return cached;
    if (client.supports("diagnosticProvider")) {
      const report = await client.pullDiagnostics(uri);
      return report?.items ?? [];
    }
    return cached;
  }
  async diagnostics(path) {
    const { client, uri } = await this.open(path);
    return { uri, items: await client.waitForDiagnostics(uri, DIAGNOSTICS_TIMEOUT_MS) };
  }
  async pullDiagnostics(path) {
    const { client, uri } = await this.open(path);
    if (!client.supports("diagnosticProvider")) {
      throw new Error("server does not support pull diagnostics (diagnosticProvider)");
    }
    const report = await client.pullDiagnostics(uri);
    return { uri, items: report?.items ?? [] };
  }
  async renameEdit(path, position, newName) {
    const { client, uri } = await this.open(path);
    return await client.rename(uri, position, newName);
  }
  async rename(path, position, newName) {
    const edit = await this.renameEdit(path, position, newName);
    if (edit === null) return [];
    return applyWorkspaceEdit(edit, this.root, this.io);
  }
  async renamePreview(path, position, newName) {
    const edit = await this.renameEdit(path, position, newName);
    if (edit === null) return { files: 0, sites: 0, paths: [] };
    const byUri = editsByUri(edit);
    let sites = 0;
    for (const edits of byUri.values()) sites += edits.length;
    const paths = [...byUri.keys()].map(uriToPath).toSorted();
    return { files: paths.length, sites, paths };
  }
  async definitions(path, position) {
    const { client, uri } = await this.open(path);
    return toLocationArray(await client.definition(uri, position));
  }
  async references(path, position) {
    const { client, uri } = await this.open(path);
    return (await client.references(uri, position)) ?? [];
  }
  async hover(path, position) {
    const { client, uri } = await this.open(path);
    if (!client.supports("hoverProvider")) {
      throw new Error("server does not support hover (hoverProvider)");
    }
    return client.hover(uri, position);
  }
  async codeActions(path, range) {
    const { client, uri } = await this.open(path);
    if (!client.supports("codeActionProvider")) {
      throw new Error("server does not support code actions (codeActionProvider)");
    }
    const context = await this.diagnosticsContext(client, uri);
    return (await client.codeActions(uri, range, context)) ?? [];
  }
  async applyCodeAction(path, range, index) {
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
  async workspaceSymbols(query, path) {
    const client = await this.clientFor(path);
    if (!client.supports("workspaceSymbolProvider")) {
      throw new Error("server does not support workspace symbols (workspaceSymbolProvider)");
    }
    return (await client.workspaceSymbols(query)) ?? [];
  }
  async inlayHints(path, range) {
    const { client, uri } = await this.open(path);
    if (!client.supports("inlayHintProvider")) {
      throw new Error("server does not support inlay hints (inlayHintProvider)");
    }
    return (await client.inlayHints(uri, range ?? this.fullRange(path))) ?? [];
  }
  dispose() {
    for (const client of this.live.values()) client.dispose();
  }
}
