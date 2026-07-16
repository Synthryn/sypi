/**
 * jardopi-code-intel/client — a minimal LSP client over an injectable transport.
 *
 * Correlates JSON-RPC requests/responses, answers the handful of server→client
 * requests we must (applyEdit, registerCapability) so servers don't stall, and
 * collects `publishDiagnostics`. The transport is injected (real = a spawned
 * server's stdio; test = an in-memory pair), so the whole client is exercised
 * without a language server.
 */
import { encodeMessage, type JsonRpcMessage, MessageBuffer } from "./rpc.ts";
import type { Location, Position, WorkspaceEdit } from "./edits.ts";

export interface Diagnostic {
  range: { start: Position; end: Position };
  message: string;
  severity?: number;
  source?: string;
}

/** Byte transport to a language server. */
export interface Transport {
  send(data: Buffer): void;
  onData(handler: (chunk: Buffer) => void): void;
  /** Fatal transport failure (spawn ENOENT, unexpected server exit). */
  onError?(handler: (error: Error) => void): void;
  dispose(): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const SEVERITY_LABEL: Record<number, string> = { 1: "error", 2: "warning", 3: "info", 4: "hint" };

/** Human-readable one-liner for a diagnostic. */
export function formatDiagnostic(uri: string, diagnostic: Diagnostic): string {
  const label = SEVERITY_LABEL[diagnostic.severity ?? 1] ?? "error";
  const line = diagnostic.range.start.line + 1;
  const col = diagnostic.range.start.character + 1;
  return `${label} ${uri}:${line}:${col}  ${diagnostic.message}`;
}

export class LspClient {
  private readonly buffer = new MessageBuffer();
  private readonly pending = new Map<number, Pending>();
  private readonly diagnostics = new Map<string, Diagnostic[]>();
  private readonly diagnosticWaiters = new Map<string, Array<(d: Diagnostic[]) => void>>();
  private nextId = 1;
  private failure: Error | undefined;

  constructor(private readonly transport: Transport) {
    this.transport.onData((chunk) => {
      for (const message of this.buffer.append(chunk)) this.dispatch(message);
    });
    this.transport.onError?.((error) => {
      this.fail(error);
    });
  }

  /** Record a fatal transport failure: reject in-flight and all future requests. */
  private fail(error: Error): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const pending of waiting) pending.reject(error);
  }

  private dispatch(message: JsonRpcMessage): void {
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const pending = this.pending.get(Number(message.id));
      if (pending === undefined) return;
      this.pending.delete(Number(message.id));
      if (message.error !== undefined) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as { uri: string; diagnostics: Diagnostic[] };
      this.diagnostics.set(params.uri, params.diagnostics);
      const waiters = this.diagnosticWaiters.get(params.uri) ?? [];
      this.diagnosticWaiters.delete(params.uri);
      for (const waiter of waiters) waiter(params.diagnostics);
      return;
    }
    // A server→client request: answer minimally so the server proceeds.
    if (message.id !== undefined && message.method !== undefined) {
      const result = message.method === "workspace/applyEdit" ? { applied: true } : null;
      this.transport.send(encodeMessage({ id: message.id, result }));
    }
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.transport.send(encodeMessage({ id, method, params }));
    });
  }

  notify(method: string, params: unknown): void {
    this.transport.send(encodeMessage({ method, params }));
  }

  /** Latest diagnostics for a URI, waiting up to `timeoutMs` for the first batch. */
  waitForDiagnostics(uri: string, timeoutMs: number): Promise<Diagnostic[]> {
    const current = this.diagnostics.get(uri);
    if (current !== undefined) return Promise.resolve(current);
    return new Promise<Diagnostic[]>((resolve) => {
      const timer = setTimeout(() => resolve(this.diagnostics.get(uri) ?? []), timeoutMs);
      const waiters = this.diagnosticWaiters.get(uri) ?? [];
      waiters.push((d) => {
        clearTimeout(timer);
        resolve(d);
      });
      this.diagnosticWaiters.set(uri, waiters);
    });
  }

  async initialize(rootUri: string): Promise<void> {
    await this.request("initialize", {
      processId: null,
      rootUri,
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          publishDiagnostics: {},
          rename: { prepareSupport: false },
        },
        workspace: { applyEdit: true, workspaceEdit: { documentChanges: true } },
      },
      workspaceFolders: [{ uri: rootUri, name: "root" }],
    });
    this.notify("initialized", {});
  }

  didOpen(uri: string, languageId: string, text: string): void {
    this.notify("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text },
    });
  }

  rename(uri: string, position: Position, newName: string): Promise<WorkspaceEdit | null> {
    return this.request("textDocument/rename", {
      textDocument: { uri },
      position,
      newName,
    });
  }

  definition(uri: string, position: Position): Promise<Location[] | Location | null> {
    return this.request("textDocument/definition", { textDocument: { uri }, position });
  }

  references(uri: string, position: Position): Promise<Location[] | null> {
    return this.request("textDocument/references", {
      textDocument: { uri },
      position,
      context: { includeDeclaration: false },
    });
  }

  dispose(): void {
    this.transport.dispose();
  }
}

/** Normalize an LSP definition result (single|array|null) to an array. */
export function toLocationArray(result: Location[] | Location | null): Location[] {
  if (result === null) return [];
  return Array.isArray(result) ? result : [result];
}
