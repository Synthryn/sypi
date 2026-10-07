import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcId,
  type RpcResponseEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { initializeCurrentMcp, type CurrentMcpTransport } from "./current-lifecycle.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_TOOL_PAGES = 32;
const MAX_TOOLS = 500;
const MAX_CATALOGUE_BYTES = 4 * MAX_CONTROL_FRAME_BYTES;
const MAX_DISCOVERY_FRAMES = 256;
const DISCOVERY_YIELD_INTERVAL = 16;
const TASK_SUPPORT = new Set(["forbidden", "optional", "required"]);

type ToolResponse = Extract<RpcResponseEnvelope, { readonly kind: "response" }>;

interface ToolProvenance {
  readonly source: unknown;
  readonly context: unknown;
  readonly account: unknown;
  readonly version: string;
  readonly generation: string | number;
  readonly name: string;
}

export interface CurrentMcpTool {
  /** Peer-supplied JSON metadata. Extensions remain untrusted and are never executed. */
  readonly descriptor: ControlObject;
  readonly provenance: ToolProvenance;
}

export interface CurrentMcpToolScope {
  readonly source: unknown;
  readonly context: unknown;
  readonly account: unknown;
  readonly version: string;
  readonly generation: string | number;
  readonly enabled: boolean;
  /** Abort immediately on disable, revocation, or source replacement. */
  readonly signal: AbortSignal;
  readonly isCurrentAuthority: () => boolean;
  readonly createTransport: (
    signal: AbortSignal,
  ) => CurrentMcpTransport | Promise<CurrentMcpTransport>;
  readonly timeoutMs?: number;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

interface PendingRequest {
  readonly id: RpcId;
  readonly result: Deferred<ToolResponse>;
}

interface DiscoveryBudget {
  readonly deadline: number;
  frames: number;
  bytes: number;
}

interface ActiveCatalogue {
  readonly scope: CurrentMcpToolScope;
  readonly controller: AbortController;
  readonly timeoutMs: number;
  readonly provenance: Omit<ToolProvenance, "name">;
  ready: boolean;
  transport?: CurrentMcpTransport;
  closeTransport?: () => void;
  abortListener?: () => void;
  listChanged: boolean;
  revision: number;
  tools?: readonly CurrentMcpTool[];
  pending?: PendingRequest;
  refresh?: Promise<readonly CurrentMcpTool[]>;
  refreshRevision?: number;
  discovery?: DiscoveryBudget;
}

class CatalogueInvalidatedError extends Error {}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error("MCP tool catalogue stopped");
}

function object(value: ControlValue | undefined): ControlObject | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as ControlObject;
}

function optionalString(value: ControlObject, field: string): boolean {
  return !Object.hasOwn(value, field) || typeof value[field] === "string";
}

function inputSchema(value: ControlValue | undefined): value is ControlObject {
  const schema = object(value);
  if (!schema || schema["type"] !== "object" || !optionalString(schema, "$schema")) return false;

  if (Object.hasOwn(schema, "properties")) {
    const properties = object(schema["properties"]);
    if (
      !properties ||
      Object.values(properties).some((property) => object(property) === undefined)
    ) {
      return false;
    }
  }
  if (Object.hasOwn(schema, "required")) {
    const required = schema["required"];
    if (
      !Array.isArray(required) ||
      required.some((name) => typeof name !== "string") ||
      new Set(required).size !== required.length
    ) {
      return false;
    }
  }
  return true;
}

function validIcons(value: ControlValue | undefined): boolean {
  if (!Array.isArray(value)) return false;
  return value.every((entry) => {
    const icon = object(entry);
    if (!icon || typeof icon["src"] !== "string" || icon["src"].length === 0) return false;
    if (!optionalString(icon, "mimeType")) return false;
    if (
      Object.hasOwn(icon, "sizes") &&
      (!Array.isArray(icon["sizes"]) || icon["sizes"].some((size) => typeof size !== "string"))
    ) {
      return false;
    }
    return !Object.hasOwn(icon, "theme") || icon["theme"] === "light" || icon["theme"] === "dark";
  });
}

function validAnnotations(value: ControlValue | undefined): boolean {
  const annotations = object(value);
  if (!annotations || !optionalString(annotations, "title")) return false;
  return ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].every(
    (field) => !Object.hasOwn(annotations, field) || typeof annotations[field] === "boolean",
  );
}

function validExecution(value: ControlValue | undefined): boolean {
  const execution = object(value);
  return (
    execution !== undefined &&
    (!Object.hasOwn(execution, "taskSupport") ||
      (typeof execution["taskSupport"] === "string" && TASK_SUPPORT.has(execution["taskSupport"])))
  );
}

function toolDescriptor(value: ControlValue): {
  readonly descriptor: ControlObject;
  readonly name: string;
} {
  const descriptor = object(value);
  const name = descriptor?.["name"];
  if (
    !descriptor ||
    typeof name !== "string" ||
    name.length === 0 ||
    !optionalString(descriptor, "title") ||
    !optionalString(descriptor, "description") ||
    !Object.hasOwn(descriptor, "inputSchema") ||
    !inputSchema(descriptor["inputSchema"]) ||
    (Object.hasOwn(descriptor, "icons") && !validIcons(descriptor["icons"])) ||
    (Object.hasOwn(descriptor, "execution") && !validExecution(descriptor["execution"])) ||
    (Object.hasOwn(descriptor, "outputSchema") && !inputSchema(descriptor["outputSchema"])) ||
    (Object.hasOwn(descriptor, "annotations") && !validAnnotations(descriptor["annotations"])) ||
    (Object.hasOwn(descriptor, "_meta") && object(descriptor["_meta"]) === undefined)
  ) {
    throw new TypeError("MCP server returned an invalid tool descriptor");
  }
  return { descriptor, name };
}

function freezeMetadata(value: ControlValue): ControlValue {
  if (value !== null && typeof value === "object") {
    if (Array.isArray(value)) {
      value.forEach(freezeMetadata);
    } else {
      Object.values(value).forEach((field) => {
        if (field !== undefined) freezeMetadata(field);
      });
    }
    Object.freeze(value);
  }
  return value;
}

function managedTransport(transport: CurrentMcpTransport): {
  readonly transport: CurrentMcpTransport;
  readonly close: () => void;
} {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    transport.close();
  };
  return {
    transport: {
      send: (frame) =>
        closed ? Promise.reject(new Error("MCP transport is closed")) : transport.send(frame),
      receive: () => transport.receive(),
      close,
    },
    close: () => close(),
  };
}

function validTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) {
    throw new RangeError(`MCP tool catalogue timeout must be between 1 and ${MAX_TIMEOUT_MS}ms`);
  }
  return timeout;
}

/** Owns one selected source connection and exposes metadata only. */
export class CurrentMcpToolCatalogue {
  readonly #onChange: (tools: readonly CurrentMcpTool[] | undefined) => void;
  readonly #onError: (error: Error) => void;
  #active: ActiveCatalogue | undefined;

  constructor(
    options: {
      readonly onChange?: (tools: readonly CurrentMcpTool[] | undefined) => void;
      readonly onError?: (error: Error) => void;
    } = {},
  ) {
    this.#onChange = options.onChange ?? (() => {});
    this.#onError = options.onError ?? (() => {});
  }

  get tools(): readonly CurrentMcpTool[] | undefined {
    const active = this.#active;
    return active && this.#isCurrent(active) ? active.tools : undefined;
  }

  async enable(scope: CurrentMcpToolScope): Promise<readonly CurrentMcpTool[]> {
    const { timeoutMs, ...scopeValues } = scope;
    const selectedScope = Object.freeze({
      ...scopeValues,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const closeError = this.disable();
    if (closeError)
      throw new Error("Previous MCP catalogue transport did not close cleanly", {
        cause: closeError,
      });
    if (this.#active) throw new Error("MCP tool catalogue changed during source replacement");
    if (
      !selectedScope.enabled ||
      selectedScope.signal.aborted ||
      !this.#authorized(selectedScope)
    ) {
      throw new Error("MCP tool catalogue is disabled or not authorized");
    }
    if (this.#active) throw new Error("MCP tool catalogue changed during authorization check");

    const active: ActiveCatalogue = {
      scope: selectedScope,
      controller: new AbortController(),
      timeoutMs: validTimeout(selectedScope.timeoutMs),
      provenance: Object.freeze({
        source: selectedScope.source,
        context: selectedScope.context,
        account: selectedScope.account,
        version: selectedScope.version,
        generation: selectedScope.generation,
      }),
      ready: false,
      listChanged: false,
      revision: 0,
    };
    this.#active = active;
    active.abortListener = () => {
      const error =
        selectedScope.signal.reason instanceof Error
          ? selectedScope.signal.reason
          : new Error("MCP catalogue disabled");
      const closeFailure = this.#stop(active, error);
      if (closeFailure) this.#report(closeFailure);
    };
    selectedScope.signal.addEventListener("abort", active.abortListener, { once: true });
    if (selectedScope.signal.aborted) active.abortListener();

    try {
      const rawTransport = await selectedScope.createTransport(active.controller.signal);
      const wrapped = managedTransport(rawTransport);
      if (this.#active !== active) {
        try {
          wrapped.close();
        } catch (error) {
          this.#report(asError(error));
        }
        throw new Error("MCP tool catalogue is disabled or not current");
      }
      active.transport = wrapped.transport;
      active.closeTransport = wrapped.close;
      this.#assertCurrent(active);
      const initialization = await initializeCurrentMcp(active.transport, {
        signal: active.controller.signal,
        timeoutMs: active.timeoutMs,
      });
      this.#assertCurrent(active);
      const toolsCapability = object(initialization.capabilities["tools"]);
      if (!toolsCapability) throw new Error("MCP server did not advertise tools capability");
      active.listChanged = toolsCapability["listChanged"] === true;
      active.ready = true;
      void this.#readLoop(active);
      return await this.refresh();
    } catch (error) {
      if (this.#active === active && !(error instanceof CatalogueInvalidatedError)) {
        this.#fail(active, error);
      }
      throw error;
    }
  }

  /** Explicitly refreshes metadata; list-changed notifications never trigger this automatically. */
  refresh(): Promise<readonly CurrentMcpTool[]> {
    const active = this.#active;
    if (!active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(new Error("MCP tool catalogue is disabled or not current"));
    }
    return this.#refresh(active);
  }

  #refresh(active: ActiveCatalogue): Promise<readonly CurrentMcpTool[]> {
    if (this.#active !== active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(new Error("MCP tool catalogue is disabled or not current"));
    }
    if (active.refresh) {
      if (active.refreshRevision === active.revision) return active.refresh;
      return active.refresh.catch(() => undefined).then(() => this.#refresh(active));
    }

    const revision = active.revision;
    const discovery: DiscoveryBudget = {
      deadline: performance.now() + active.timeoutMs,
      frames: 0,
      bytes: 0,
    };
    active.discovery = discovery;
    const work = this.#loadTools(active, revision, discovery);
    let request: Promise<readonly CurrentMcpTool[]>;
    request = this.#withTimeout(active, work)
      .catch((error: unknown) => {
        if (!(error instanceof CatalogueInvalidatedError) && this.#active === active) {
          this.#fail(active, error);
        }
        throw error;
      })
      .finally(() => {
        if (active.refresh === request) {
          delete active.refresh;
          delete active.refreshRevision;
        }
        if (active.discovery === discovery) delete active.discovery;
      });
    active.refresh = request;
    active.refreshRevision = revision;
    return request;
  }

  /** Detaches metadata before closing the caller-owned transport. */
  disable(): Error | undefined {
    return this.#active ? this.#stop(this.#active, new Error("MCP catalogue disabled")) : undefined;
  }

  async #loadTools(
    active: ActiveCatalogue,
    revision: number,
    discovery: DiscoveryBudget,
  ): Promise<readonly CurrentMcpTool[]> {
    const tools: CurrentMcpTool[] = [];
    const names = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      this.#assertCurrent(active);
      this.#checkDiscovery(discovery);
      const response = await this.#requestTools(active, cursor, discovery);
      this.#assertCurrent(active);
      this.#checkDiscovery(discovery);
      if (active.revision !== revision)
        throw new CatalogueInvalidatedError("MCP tool list changed during refresh");
      if ("error" in response) throw new Error(`MCP tools/list failed: ${response.error.message}`);

      const result = object(response.result);
      if (!result || !Array.isArray(result["tools"])) {
        throw new TypeError("MCP server returned an invalid tools/list result");
      }
      const pageTools = result["tools"];
      if (tools.length + pageTools.length > MAX_TOOLS) {
        throw new RangeError("MCP tool catalogue exceeded its item limit");
      }
      for (const value of pageTools) {
        this.#checkDiscovery(discovery);
        const { descriptor, name } = toolDescriptor(value);
        if (names.has(name)) throw new TypeError("MCP server returned duplicate tool names");
        names.add(name);
        tools.push({
          descriptor: freezeMetadata(descriptor) as ControlObject,
          provenance: Object.freeze({ ...active.provenance, name }),
        });
      }

      if (!Object.hasOwn(result, "nextCursor")) break;
      const nextCursor = result["nextCursor"];
      if (typeof nextCursor !== "string" || cursors.has(nextCursor)) {
        throw new TypeError("MCP server returned an invalid or cyclic tool cursor");
      }
      cursors.add(nextCursor);
      cursor = nextCursor;
      if (page === MAX_TOOL_PAGES - 1) {
        throw new RangeError("MCP tool catalogue exceeded its page limit");
      }
    }

    this.#assertCurrent(active);
    this.#checkDiscovery(discovery);
    if (active.revision !== revision)
      throw new CatalogueInvalidatedError("MCP tool list changed during refresh");
    active.tools = Object.freeze(tools);
    this.#notify(active.tools);
    this.#assertCurrent(active);
    if (active.revision !== revision)
      throw new CatalogueInvalidatedError("MCP tool list changed during refresh");
    return active.tools;
  }

  async #requestTools(
    active: ActiveCatalogue,
    cursor: string | undefined,
    discovery: DiscoveryBudget,
  ): Promise<ToolResponse> {
    this.#assertCurrent(active);
    this.#checkDiscovery(discovery);
    if (!active.ready || !active.transport || active.pending)
      throw new Error("MCP catalogue already has a pending request");
    const id = randomUUID();
    const frame = encodeRpcRequest("tools/list", id, cursor === undefined ? undefined : { cursor });
    this.#countDiscoveryFrame(discovery, frame);
    const result = deferred<ToolResponse>();
    const pending: PendingRequest = { id, result };
    active.pending = pending;

    try {
      const transport = active.transport;
      const send = Promise.resolve().then(() => transport.send(frame));
      const exchange = Promise.all([send, result.promise]);
      const [_, response] = await exchange;
      this.#assertCurrent(active);
      return response;
    } catch (error) {
      if (active.pending === pending) {
        delete active.pending;
        result.reject(error);
      }
      throw error;
    }
  }

  async #readLoop(active: ActiveCatalogue): Promise<void> {
    try {
      while (this.#isCurrent(active)) {
        if (!active.transport) return;
        const frame = await active.transport.receive();
        if (!this.#isCurrent(active)) return;
        const discovery = active.discovery;
        if (discovery) {
          this.#countDiscoveryFrame(discovery, frame);
          if (discovery.frames % DISCOVERY_YIELD_INTERVAL === 0) {
            await yieldToEventLoop();
            if (!this.#isCurrent(active)) return;
            this.#checkDiscovery(discovery);
          }
        }
        const message = parseRpcEnvelope(frame);
        if (message.kind === "response") {
          const pending = active.pending;
          if (!pending) continue;
          if (message.id !== pending.id || typeof message.id !== typeof pending.id) {
            throw new TypeError("JSON-RPC response ID mismatch");
          }
          delete active.pending;
          pending.result.resolve(message);
          continue;
        }
        if (message.kind === "request") {
          if (!active.transport) return;
          if (message.method === "ping") {
            if (message.params !== undefined && object(message.params) === undefined) {
              await active.transport.send(
                encodeRpcResponse(message.id, {
                  error: { code: -32602, message: "Invalid ping parameters" },
                }),
              );
            } else {
              await active.transport.send(encodeRpcResponse(message.id, { result: {} }));
            }
          } else {
            await active.transport.send(
              encodeRpcResponse(message.id, {
                error: { code: -32601, message: "Method not supported by metadata catalogue" },
              }),
            );
          }
          continue;
        }
        if (message.kind === "notification") {
          if (message.method === "notifications/tools/list_changed" && active.listChanged) {
            active.revision++;
            delete active.tools;
            this.#notify(undefined);
          }
          continue;
        }
        throw new TypeError("MCP server sent an unmatched JSON-RPC error");
      }
    } catch (error) {
      if (this.#active === active) this.#fail(active, error);
    }
  }

  async #withTimeout<T>(active: ActiveCatalogue, work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error("MCP tools/list timed out");
        this.#fail(active, error);
        reject(error);
      }, active.timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  #checkDiscovery(discovery: DiscoveryBudget): void {
    if (performance.now() >= discovery.deadline) throw new Error("MCP tools/list timed out");
  }

  #countDiscoveryFrame(discovery: DiscoveryBudget, frame: Uint8Array): void {
    this.#checkDiscovery(discovery);
    if (++discovery.frames > MAX_DISCOVERY_FRAMES) {
      throw new RangeError("MCP tools/list exceeded its frame limit");
    }
    if (frame.byteLength > MAX_CONTROL_FRAME_BYTES) {
      throw new RangeError("MCP tools/list frame exceeded its byte limit");
    }
    discovery.bytes += frame.byteLength;
    if (discovery.bytes > MAX_CATALOGUE_BYTES) {
      throw new RangeError("MCP tool catalogue exceeded its byte limit");
    }
  }

  #authorized(scope: CurrentMcpToolScope): boolean {
    try {
      return scope.isCurrentAuthority();
    } catch {
      return false;
    }
  }

  #isCurrent(active: ActiveCatalogue): boolean {
    if (this.#active !== active || active.controller.signal.aborted) return false;
    const authorized = this.#authorized(active.scope);
    if (this.#active !== active || active.controller.signal.aborted) return false;
    if (active.scope.signal.aborted || !authorized) {
      const closeError = this.#stop(
        active,
        new Error("MCP tool catalogue is no longer authorized"),
      );
      if (closeError) this.#report(closeError);
      return false;
    }
    return true;
  }

  #assertCurrent(active: ActiveCatalogue): void {
    if (!this.#isCurrent(active)) throw new Error("MCP tool catalogue is disabled or not current");
  }

  #stop(active: ActiveCatalogue, reason: Error): Error | undefined {
    if (this.#active !== active) return undefined;
    this.#active = undefined;
    active.revision++;
    active.ready = false;
    delete active.discovery;
    delete active.tools;
    if (active.abortListener)
      active.scope.signal.removeEventListener("abort", active.abortListener);
    if (!active.controller.signal.aborted) active.controller.abort(reason);
    const pending = active.pending;
    delete active.pending;
    pending?.result.reject(reason);
    let closeError: Error | undefined;
    try {
      active.closeTransport?.();
    } catch (error) {
      closeError = asError(error);
    }
    this.#notify(undefined);
    return closeError;
  }

  #fail(active: ActiveCatalogue, cause: unknown): void {
    const error = asError(cause);
    const closeError = this.#stop(active, error);
    this.#report(error);
    if (closeError) this.#report(closeError);
  }

  #notify(tools: readonly CurrentMcpTool[] | undefined): void {
    try {
      this.#onChange(tools);
    } catch (error) {
      this.#report(asError(error));
    }
  }

  #report(error: Error): void {
    try {
      this.#onError(error);
    } catch {
      // Observer failures cannot restore a disabled source or publish stale metadata.
    }
  }
}
