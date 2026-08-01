/**
 * sypi-code-intel/client — a minimal LSP client over an injectable transport.
 *
 * Answers server→client requests (applyEdit, registerCapability) so servers don't
 * stall. The transport is injected so the client is exercised without a real
 * language server.
 */
import { encodeMessage, type JsonRpcMessage, MessageBuffer } from "./rpc.ts";
import type { Location, Position, Range, WorkspaceEdit } from "./edits.ts";

export interface Diagnostic {
  range: { start: Position; end: Position };
  message: string;
  severity?: number;
  source?: string;
}

/** LSP markup: a plain string, a language-tagged block, or a MarkupContent. */
export type MarkedString = string | { language: string; value: string };

export interface Hover {
  contents: { kind: string; value: string } | MarkedString | MarkedString[];
  range?: Range;
}

/** A server-offered fix/refactor. `edit` may be absent until resolved. */
export interface CodeAction {
  title: string;
  kind?: string;
  edit?: WorkspaceEdit;
  data?: unknown;
}

export interface WorkspaceSymbol {
  name: string;
  kind: number;
  location: Location;
  containerName?: string;
}

export interface InlayHint {
  position: Position;
  label: string | Array<{ value: string }>;
  kind?: number;
}

/** A `textDocument/diagnostic` (pull) report. */
export interface DiagnosticReport {
  items?: Diagnostic[];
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

export type ApplyWorkspaceEditHandler = (edit: unknown) => boolean | Promise<boolean>;

const SEVERITY_LABEL: Record<number, string> = { 1: "error", 2: "warning", 3: "info", 4: "hint" };

export function formatDiagnostic(uri: string, diagnostic: Diagnostic): string {
  const label = SEVERITY_LABEL[diagnostic.severity ?? 1] ?? "error";
  const line = diagnostic.range.start.line + 1;
  const col = diagnostic.range.start.character + 1;
  return `${label} ${uri}:${line}:${col}  ${diagnostic.message}`;
}

function markedToString(value: MarkedString): string {
  return typeof value === "string" ? value : value.value;
}

/** Flatten an LSP Hover's contents (string · MarkedString(s) · MarkupContent) to text. */
export function formatHover(hover: Hover): string {
  const { contents } = hover;
  if (typeof contents === "string") return contents.trim();
  if (Array.isArray(contents)) return contents.map(markedToString).join("\n").trim();
  return contents.value.trim();
}

/** Flatten an inlay-hint label (a string or labelled parts) to text. */
export function formatInlayLabel(label: string | Array<{ value: string }>): string {
  return typeof label === "string" ? label : label.map((part) => part.value).join("");
}

export class LspClient {
  private readonly buffer = new MessageBuffer();
  private readonly pending = new Map<number, Pending>();
  private readonly diagnostics = new Map<string, Diagnostic[]>();
  private readonly diagnosticWaiters = new Map<string, Array<(d: Diagnostic[]) => void>>();
  private nextId = 1;
  private failure: Error | undefined;
  private readonly failureHandlers = new Set<(error: Error) => void>();
  private serverCapabilities: Record<string, unknown> = {};
  private readonly transport: Transport;
  private readonly applyWorkspaceEdit: ApplyWorkspaceEditHandler | undefined;

  constructor(transport: Transport, applyWorkspaceEdit?: ApplyWorkspaceEditHandler) {
    this.transport = transport;
    this.applyWorkspaceEdit = applyWorkspaceEdit;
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
    const handlers = [...this.failureHandlers];
    this.failureHandlers.clear();
    for (const handler of handlers) handler(error);
  }

  /**
   * Subscribe to a fatal transport failure (server crash/exit). Fires once; if
   * the client has already failed, fires immediately. Lets the owner evict a dead
   * client so the next request re-spawns instead of reusing a no-op transport.
   */
  onFailure(handler: (error: Error) => void): void {
    if (this.failure !== undefined) {
      handler(this.failure);
      return;
    }
    this.failureHandlers.add(handler);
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
    // A server→client request must receive a response, but applyEdit can only
    // succeed after the host's edit path reports a real application.
    if (message.id !== undefined && message.method !== undefined) {
      if (message.method === "workspace/applyEdit") {
        void this.respondApplyEdit(message.id, message.params);
      } else {
        this.transport.send(encodeMessage({ id: message.id, result: null }));
      }
    }
  }

  private async respondApplyEdit(id: JsonRpcMessage["id"], params: unknown): Promise<void> {
    if (
      this.applyWorkspaceEdit === undefined ||
      typeof params !== "object" ||
      params === null ||
      !("edit" in params)
    ) {
      this.transport.send(
        encodeMessage({
          id,
          result: { applied: false, failureReason: "workspace edit is unsupported or malformed" },
        }),
      );
      return;
    }
    try {
      const applied = await this.applyWorkspaceEdit(params.edit);
      this.transport.send(
        encodeMessage({
          id,
          result: applied
            ? { applied: true }
            : { applied: false, failureReason: "workspace edit was refused" },
        }),
      );
    } catch (error) {
      this.transport.send(
        encodeMessage({
          id,
          result: {
            applied: false,
            failureReason: error instanceof Error ? error.message : String(error),
          },
        }),
      );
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
      let settled = false;
      const settle = (d: Diagnostic[]): void => {
        if (settled) return;
        settled = true;
        resolve(d);
      };
      const waiters = this.diagnosticWaiters.get(uri) ?? [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter = (d: Diagnostic[]): void => {
        if (timer !== undefined) clearTimeout(timer);
        settle(d);
      };
      waiters.push(waiter);
      this.diagnosticWaiters.set(uri, waiters);
      timer = setTimeout(() => {
        const registered = this.diagnosticWaiters.get(uri);
        if (registered !== undefined) {
          const index = registered.indexOf(waiter);
          if (index >= 0) registered.splice(index, 1);
          if (registered.length === 0) this.diagnosticWaiters.delete(uri);
        }
        settle(this.diagnostics.get(uri) ?? []);
      }, timeoutMs);
    });
  }

  async initialize(rootUri: string): Promise<void> {
    const result = await this.request<{ capabilities?: Record<string, unknown> } | null>(
      "initialize",
      {
        processId: null,
        rootUri,
        capabilities: {
          textDocument: {
            synchronization: { didSave: true },
            publishDiagnostics: {},
            rename: { prepareSupport: false },
            hover: {},
            codeAction: {},
            inlayHint: {},
            diagnostic: {},
          },
          workspace: {
            applyEdit: true,
            workspaceEdit: { documentChanges: true },
            symbol: {},
          },
        },
        workspaceFolders: [{ uri: rootUri, name: "root" }],
      },
    );
    this.serverCapabilities = result?.capabilities ?? {};
    this.notify("initialized", {});
  }

  /** Whether the server advertised support for a capability (e.g. `hoverProvider`). */
  supports(capability: string): boolean {
    return Boolean(this.serverCapabilities[capability]);
  }

  /** The raw advertised value of a capability (for options like `resolveProvider`). */
  capability(name: string): unknown {
    return this.serverCapabilities[name];
  }

  /** Diagnostics last received via `publishDiagnostics` (push) for a URI. */
  getDiagnostics(uri: string): Diagnostic[] {
    return this.diagnostics.get(uri) ?? [];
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

  hover(uri: string, position: Position): Promise<Hover | null> {
    return this.request("textDocument/hover", { textDocument: { uri }, position });
  }

  codeActions(uri: string, range: Range, diagnostics: Diagnostic[]): Promise<CodeAction[] | null> {
    return this.request("textDocument/codeAction", {
      textDocument: { uri },
      range,
      context: { diagnostics },
    });
  }

  resolveCodeAction(action: CodeAction): Promise<CodeAction> {
    return this.request("codeAction/resolve", action);
  }

  /** Pull diagnostics on demand (`textDocument/diagnostic`), independent of push. */
  pullDiagnostics(uri: string): Promise<DiagnosticReport | null> {
    return this.request("textDocument/diagnostic", { textDocument: { uri } });
  }

  workspaceSymbols(query: string): Promise<WorkspaceSymbol[] | null> {
    return this.request("workspace/symbol", { query });
  }

  inlayHints(uri: string, range: Range): Promise<InlayHint[] | null> {
    return this.request("textDocument/inlayHint", { textDocument: { uri }, range });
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
