import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcId,
  type RpcResponseEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../protocol/src/session-contract.ts";
import {
  initializeCurrentMcp,
  type CurrentMcpTransport,
  type McpProtocolVersion,
} from "./current-lifecycle.ts";
import { McpHttpConnectionError } from "./http-transport-shared.ts";
import { answerServerRequest, ClientWait, type McpClientHandlers } from "./client-requests.ts";
import {
  object,
  catalogueDescriptor,
  catalogueEntry,
  freezeMetadata,
  contextCallResult,
  toolCallResult,
} from "./catalogue-validation.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_CATALOGUE_PAGES = 32;
const MAX_CATALOGUE_ITEMS = 500;
const MAX_CATALOGUE_BYTES = 4 * MAX_CONTROL_FRAME_BYTES;
const MAX_DISCOVERY_FRAMES = 256;
const DISCOVERY_YIELD_INTERVAL = 16;

type CatalogueResponse = Extract<RpcResponseEnvelope, { readonly kind: "response" }>;

export type CurrentMcpCatalogueFamily = "tools" | "resources" | "resourceTemplates" | "prompts";
export type CurrentMcpContextFamily = "resources" | "prompts";
interface CurrentMcpInvocationInput<F extends "tools" | CurrentMcpContextFamily> {
  readonly entry: CurrentMcpCatalogueEntry<F>;
  readonly arguments: ControlObject;
  readonly authorizeInvocation?: () => boolean;
  readonly signal?: AbortSignal;
}
export type CurrentMcpToolInvocation = CurrentMcpInvocationInput<"tools">;
export type CurrentMcpContextInvocation = CurrentMcpInvocationInput<CurrentMcpContextFamily>;
export type CurrentMcpInvocationResult =
  | { readonly status: "denied" }
  | { readonly status: "completed"; readonly value: ControlObject }
  | { readonly status: "unknown"; readonly diagnostic?: string };

export interface CurrentMcpCatalogueProvenance {
  readonly source: unknown;
  readonly context: unknown;
  readonly account: unknown;
  readonly version: string;
  readonly generation: string | number;
  readonly serverIdentity?: string;
  readonly catalogueRevision?: number;
}

export type CatalogueIdentity =
  | { readonly family: "tools"; readonly name: string }
  | { readonly family: "resources"; readonly uri: string }
  | { readonly family: "resourceTemplates"; readonly uriTemplate: string }
  | { readonly family: "prompts"; readonly name: string };

interface CatalogueEntryFor<F extends CurrentMcpCatalogueFamily> {
  /** Peer-supplied JSON metadata. Extensions remain untrusted and are never executed. */
  readonly descriptor: ControlObject;
  readonly provenance: CurrentMcpCatalogueProvenance &
    Extract<CatalogueIdentity, { readonly family: F }>;
}

export type CurrentMcpCatalogueEntry<
  F extends CurrentMcpCatalogueFamily = CurrentMcpCatalogueFamily,
> = F extends CurrentMcpCatalogueFamily ? CatalogueEntryFor<F> : never;

export interface CurrentMcpCatalogueScope {
  readonly protocolVersion?: McpProtocolVersion;
  readonly source: unknown;
  readonly context: unknown;
  readonly account: unknown;
  readonly version: string;
  readonly generation: string | number;
  /** Trusted digest of endpoint/launch, configuration and account reference; never credentials. */
  readonly serverIdentity?: string;
  readonly enabled: boolean;
  /** Abort immediately on disable, revocation, or source replacement. */
  readonly signal: AbortSignal;
  readonly isCurrentAuthority: () => boolean;
  readonly createTransport: (
    signal: AbortSignal,
  ) => CurrentMcpTransport | Promise<CurrentMcpTransport>;
  readonly timeoutMs?: number;
  /** What this client offers the server and answers for it; without it the server is offered nothing. */
  readonly client?: McpClientHandlers;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

interface PendingRequest {
  readonly id: RpcId;
  readonly result: Deferred<CatalogueResponse>;
  readonly invocationFamily?: "tools" | "resources" | "prompts";
  acceptedInvocationResult?: ControlObject;
}

interface DiscoveryBudget {
  readonly method: string;
  deadline: number;
  frames: number;
  bytes: number;
}

interface CatalogueState {
  supported: boolean;
  listChanged: boolean;
  revision: number;
  entries?: readonly CurrentMcpCatalogueEntry[];
}
interface ActiveCatalogue extends CatalogueState {
  readonly scope: CurrentMcpCatalogueScope;
  readonly controller: AbortController;
  readonly timeoutMs: number;
  readonly wait: ClientWait;
  readonly provenance: CurrentMcpCatalogueProvenance;
  ready: boolean;
  instructions?: string;
  subscribe: boolean;
  readonly subscriptions: Set<string>;
  transport?: CurrentMcpTransport;
  closeTransport?: () => void;
  abortListener?: () => void;
  readonly catalogues: Partial<Record<CurrentMcpCatalogueFamily, CatalogueState>>;
  pending?: PendingRequest;
  refresh?: Promise<readonly CurrentMcpCatalogueEntry[]>;
  refreshRevision?: number;
  refreshFamily?: CurrentMcpCatalogueFamily;
  discovery?: DiscoveryBudget;
  invocation?: DiscoveryBudget;
}

const CATALOGUE_FAMILIES = {
  tools: {
    capability: "tools",
    method: "tools/list",
    resultField: "tools",
    label: "tool",
    listChanged: "notifications/tools/list_changed",
  },
  resources: {
    capability: "resources",
    method: "resources/list",
    resultField: "resources",
    label: "resource",
    listChanged: "notifications/resources/list_changed",
  },
  resourceTemplates: {
    capability: "resources",
    method: "resources/templates/list",
    resultField: "resourceTemplates",
    label: "resource template",
    listChanged: "notifications/resources/list_changed",
  },
  prompts: {
    capability: "prompts",
    method: "prompts/list",
    resultField: "prompts",
    label: "prompt",
    listChanged: "notifications/prompts/list_changed",
  },
} satisfies Record<
  CurrentMcpCatalogueFamily,
  {
    readonly capability: string;
    readonly method: string;
    readonly resultField: string;
    readonly label: string;
    readonly listChanged: string;
  }
>;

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
      ...(transport.listen ? { listen: transport.listen.bind(transport) } : {}),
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

/** Owns one selected source connection and its metadata and invocation exchanges. */
export class CurrentMcpCatalogue<F extends CurrentMcpCatalogueFamily = CurrentMcpCatalogueFamily> {
  readonly #family: F;
  readonly #allowContextOnly: boolean;
  readonly #onChange: (entries: readonly CurrentMcpCatalogueEntry<F>[] | undefined) => void;
  readonly #onError: (error: Error) => void;
  #active: ActiveCatalogue | undefined;

  constructor(
    family: F,
    options: {
      readonly onChange?: (entries: readonly CurrentMcpCatalogueEntry<F>[] | undefined) => void;
      readonly onError?: (error: Error) => void;
      readonly allowContextOnly?: boolean;
    } = {},
  ) {
    if (!Object.hasOwn(CATALOGUE_FAMILIES, family)) {
      throw new TypeError("MCP catalogue family is not supported");
    }
    this.#family = family;
    this.#allowContextOnly = options.allowContextOnly === true;
    this.#onChange = options.onChange ?? (() => {});
    this.#onError = options.onError ?? (() => {});
  }

  get entries(): readonly CurrentMcpCatalogueEntry<F>[] | undefined {
    const active = this.#active;
    return active && this.#isCurrent(active)
      ? (active.entries as readonly CurrentMcpCatalogueEntry<F>[] | undefined)
      : undefined;
  }

  #state(active: ActiveCatalogue, family: CurrentMcpCatalogueFamily): CatalogueState {
    if (family === this.#family) return active;
    const state = active.catalogues[family];
    if (!state) throw new Error("MCP catalogue family state is unavailable");
    return state;
  }

  /** Tells the connected server something happened; the server may ignore it, and nothing waits for it. */
  notify(method: string): void {
    const active = this.#active;
    if (active?.ready && active.transport && this.#isCurrent(active))
      active.transport.send(encodeRpcNotification(method)).catch(() => {});
  }

  /** What the connected server said about using it, as sent. */
  get instructions(): string | undefined {
    const active = this.#active;
    return active && this.#isCurrent(active) ? active.instructions : undefined;
  }

  get isBusy(): boolean {
    const active = this.#active;
    return Boolean(active && (active.pending || active.refresh || active.invocation));
  }
  get supportsResourceSubscription(): boolean {
    const active = this.#active;
    return active !== undefined && this.#isCurrent(active) && active.subscribe;
  }

  supportsFamily(family: CurrentMcpCatalogueFamily): boolean {
    const active = this.#active;
    return (
      active !== undefined &&
      active.ready &&
      this.#isCurrent(active) &&
      this.#state(active, family).supported
    );
  }

  contextEntries(
    family: CurrentMcpContextFamily,
  ): readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[] | undefined {
    const active = this.#active;
    return active && this.#isCurrent(active)
      ? (this.#state(active, family).entries as
          | readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]
          | undefined)
      : undefined;
  }

  refreshContext(
    family: CurrentMcpContextFamily,
  ): Promise<readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]> {
    const active = this.#active;
    if (!active || !this.supportsFamily(family))
      return Promise.reject(new Error("MCP context family is not advertised or current"));
    return this.#refresh(active, family) as Promise<
      readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]
    >;
  }

  invokeTool(input: CurrentMcpToolInvocation): Promise<CurrentMcpInvocationResult> {
    return this.#invoke("tools", input);
  }

  invokeContext(input: CurrentMcpContextInvocation): Promise<CurrentMcpInvocationResult> {
    return this.#invoke(input.entry.provenance.family, input);
  }

  async #invoke(
    family: "tools" | CurrentMcpContextFamily,
    input: CurrentMcpToolInvocation | CurrentMcpContextInvocation,
  ): Promise<CurrentMcpInvocationResult> {
    const active = this.#active;
    const current = () =>
      input.entry.provenance.family === family &&
      active !== undefined &&
      this.#isCurrent(active) &&
      this.#state(active, family).entries?.includes(input.entry) === true &&
      !input.signal?.aborted;
    if (
      !active ||
      !current() ||
      active.pending ||
      active.refresh ||
      active.invocation ||
      !active.transport
    )
      return { status: "denied" };
    const id = randomUUID();
    if (
      family !== "tools" &&
      (Object.values(input.arguments).some((value) => typeof value !== "string") ||
        (family === "resources" && Object.keys(input.arguments).length !== 0))
    )
      return { status: "denied" };
    const provenance = input.entry.provenance;
    const method =
      family === "tools" ? "tools/call" : family === "resources" ? "resources/read" : "prompts/get";
    const params: ControlObject =
      provenance.family === "resources"
        ? { uri: provenance.uri }
        : { name: provenance.name, arguments: input.arguments };
    const frame = encodeRpcRequest(method, id, params);
    const result = deferred<CatalogueResponse>();
    const pending: PendingRequest = { id, result, invocationFamily: family };
    const budget: DiscoveryBudget = {
      method,
      deadline: performance.now() + active.timeoutMs,
      frames: 0,
      bytes: 0,
    };
    void result.promise.catch(() => {});
    const abort = () => {
      // Cancellation is best effort, never evidence that a remote effect rolled back.
      void active.transport
        ?.send(
          encodeRpcNotification("notifications/cancelled", {
            requestId: id,
            reason: "User cancelled invocation",
          }),
        )
        .catch(() => {});
      this.#stop(active, new Error("MCP invocation cancelled"));
    };
    input.signal?.addEventListener("abort", abort, { once: true });
    let diagnostic: string | undefined;
    try {
      let authorized = false;
      try {
        authorized = input.authorizeInvocation?.() === true;
      } catch {
        /* Deny unavailable authority. */
      }
      if (
        !authorized ||
        !current() ||
        active.pending ||
        active.refresh ||
        active.invocation ||
        !active.transport
      )
        return { status: "denied" };
      this.#countDiscoveryFrame(budget, frame);
      active.invocation = budget;
      active.pending = pending;
      // No asynchronous boundary separates live authorization from the effect send.
      const send = active.transport.send(frame);
      await this.#withTimeout(active, Promise.all([send, result.promise]), method);
    } catch (error) {
      if (error instanceof McpHttpConnectionError) diagnostic = error.message;
      this.#stop(active, new Error("MCP invocation outcome is unknown"));
    } finally {
      input.signal?.removeEventListener("abort", abort);
      if (active.pending === pending) delete active.pending;
      if (active.invocation === budget) delete active.invocation;
    }
    // Completion knowledge survives later revocation, cancellation, and send failure.
    return pending.acceptedInvocationResult
      ? { status: "completed", value: pending.acceptedInvocationResult }
      : { status: "unknown", ...(diagnostic === undefined ? {} : { diagnostic }) };
  }

  async enable(scope: CurrentMcpCatalogueScope): Promise<readonly CurrentMcpCatalogueEntry<F>[]> {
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
    if (this.#active)
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue changed during source replacement`,
      );
    if (
      !selectedScope.enabled ||
      selectedScope.signal.aborted ||
      !this.#authorized(selectedScope)
    ) {
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not authorized`,
      );
    }
    if (this.#active)
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue changed during authorization check`,
      );

    const active: ActiveCatalogue = {
      scope: selectedScope,
      controller: new AbortController(),
      timeoutMs: validTimeout(selectedScope.timeoutMs),
      wait: new ClientWait(),
      provenance: Object.freeze({
        source: selectedScope.source,
        context: selectedScope.context,
        account: selectedScope.account,
        version: selectedScope.version,
        generation: selectedScope.generation,
        ...(selectedScope.serverIdentity === undefined
          ? {}
          : { serverIdentity: selectedScope.serverIdentity }),
      }),
      ready: false,
      subscribe: false,
      subscriptions: new Set(),
      supported: false,
      catalogues: {},
      listChanged: false,
      revision: 0,
    };
    for (const family of Object.keys(CATALOGUE_FAMILIES) as CurrentMcpCatalogueFamily[]) {
      if (family !== this.#family)
        active.catalogues[family] = { supported: false, listChanged: false, revision: 0 };
    }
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
        throw new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
        );
      }
      active.transport = wrapped.transport;
      active.closeTransport = wrapped.close;
      this.#assertCurrent(active);
      const initialization = await initializeCurrentMcp(active.transport, {
        ...(selectedScope.protocolVersion === undefined
          ? {}
          : { protocolVersion: selectedScope.protocolVersion }),
        signal: active.controller.signal,
        timeoutMs: active.timeoutMs,
        ...(selectedScope.client ? { clientCapabilities: selectedScope.client.capabilities } : {}),
      });
      this.#assertCurrent(active);
      for (const family of Object.keys(CATALOGUE_FAMILIES) as CurrentMcpCatalogueFamily[]) {
        const state = this.#state(active, family);
        const capability = object(
          initialization.capabilities[CATALOGUE_FAMILIES[family].capability],
        );
        state.supported = capability !== undefined;
        state.listChanged = capability?.["listChanged"] === true;
      }
      active.subscribe = object(initialization.capabilities["resources"])?.["subscribe"] === true;
      if (initialization.instructions !== undefined)
        active.instructions = initialization.instructions;
      if (
        !active.supported &&
        !(
          this.#family === "tools" &&
          this.#allowContextOnly &&
          (this.#state(active, "resources").supported || this.#state(active, "prompts").supported)
        )
      )
        throw new Error(
          `MCP server did not advertise ${CATALOGUE_FAMILIES[this.#family].capability} capability`,
        );
      active.ready = true;
      void this.#readLoop(active);
      if (
        active.subscribe ||
        Object.keys(CATALOGUE_FAMILIES).some(
          (family) => this.#state(active, family as CurrentMcpCatalogueFamily).listChanged,
        )
      )
        await active.transport.listen?.();
      return await this.refresh();
    } catch (error) {
      if (this.#active === active && !(error instanceof CatalogueInvalidatedError)) {
        this.#fail(active, error);
      }
      throw error;
    }
  }

  /** Explicitly refreshes metadata; list-changed notifications never trigger this automatically. */
  refresh(): Promise<readonly CurrentMcpCatalogueEntry<F>[]> {
    const active = this.#active;
    if (!active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(
        new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
        ),
      );
    }
    return this.#refresh(active) as Promise<readonly CurrentMcpCatalogueEntry<F>[]>;
  }

  #refresh(
    active: ActiveCatalogue,
    family: CurrentMcpCatalogueFamily = this.#family,
  ): Promise<readonly CurrentMcpCatalogueEntry[]> {
    if (this.#active !== active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(
        new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
        ),
      );
    }
    const state = this.#state(active, family);
    if (active.invocation) {
      return Promise.reject(new Error("MCP catalogue already has an invocation exchange"));
    }
    if (active.refresh) {
      if (active.refreshFamily !== family)
        return Promise.reject(new Error("MCP catalogue discovery is busy"));
      if (active.refreshRevision === state.revision) return active.refresh;
      return active.refresh.catch(() => undefined).then(() => this.#refresh(active, family));
    }

    if (!state.supported) {
      state.entries = Object.freeze([]);
      return Promise.resolve(state.entries);
    }
    const revision = state.revision;
    const discovery: DiscoveryBudget = {
      method: CATALOGUE_FAMILIES[family].method,
      deadline: performance.now() + active.timeoutMs,
      frames: 0,
      bytes: 0,
    };
    active.discovery = discovery;
    const work = this.#loadEntries(active, family, revision, discovery);
    let request: Promise<readonly CurrentMcpCatalogueEntry[]>;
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
          delete active.refreshFamily;
        }
        if (active.discovery === discovery) delete active.discovery;
      });
    active.refresh = request;
    active.refreshRevision = revision;
    active.refreshFamily = family;
    return request;
  }

  /** Detaches metadata before closing the caller-owned transport. */
  disable(): Error | undefined {
    return this.#active ? this.#stop(this.#active, new Error("MCP catalogue disabled")) : undefined;
  }

  async #loadEntries(
    active: ActiveCatalogue,
    family: CurrentMcpCatalogueFamily,
    revision: number,
    discovery: DiscoveryBudget,
  ): Promise<readonly CurrentMcpCatalogueEntry[]> {
    const state = this.#state(active, family);
    const entries: CurrentMcpCatalogueEntry[] = [];
    const identities = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_CATALOGUE_PAGES; page++) {
      this.#assertCurrent(active);
      this.#checkDiscovery(discovery);
      const response = await this.#requestPage(active, cursor, discovery);
      this.#assertCurrent(active);
      this.#checkDiscovery(discovery);
      if (state.revision !== revision)
        throw new CatalogueInvalidatedError(
          `MCP ${CATALOGUE_FAMILIES[family].label} list changed during refresh`,
        );
      const contract = CATALOGUE_FAMILIES[family];
      if ("error" in response)
        throw new Error(`MCP ${contract.method} failed: ${response.error.message}`);

      const result = object(response.result);
      const pageEntries = result?.[contract.resultField];
      if (!result || !Array.isArray(pageEntries)) {
        throw new TypeError(`MCP server returned an invalid ${contract.method} result`);
      }
      if (entries.length + pageEntries.length > MAX_CATALOGUE_ITEMS) {
        throw new RangeError(`MCP ${contract.label} catalogue exceeded its item limit`);
      }
      for (const value of pageEntries) {
        this.#checkDiscovery(discovery);
        const { descriptor, identity, key } = catalogueDescriptor(family, value);
        if (
          family === "tools" &&
          ["2024-11-05", "2025-03-26"].includes(active.scope.protocolVersion ?? "") &&
          Object.hasOwn(descriptor, "outputSchema")
        )
          throw new TypeError("Structured MCP tool output requires revision 2025-06-18 or newer");
        if (identities.has(key)) {
          throw new TypeError(
            family === "tools"
              ? "MCP server returned duplicate tool names"
              : `MCP server returned duplicate ${contract.label} identities`,
          );
        }
        identities.add(key);
        entries.push(
          catalogueEntry(
            freezeMetadata(descriptor) as ControlObject,
            {
              ...active.provenance,
              catalogueRevision: revision,
            },
            identity,
          ),
        );
      }

      if (!Object.hasOwn(result, "nextCursor")) break;
      const nextCursor = result["nextCursor"];
      if (typeof nextCursor !== "string" || cursors.has(nextCursor)) {
        throw new TypeError(`MCP server returned an invalid or cyclic ${contract.label} cursor`);
      }
      cursors.add(nextCursor);
      cursor = nextCursor;
      if (page === MAX_CATALOGUE_PAGES - 1) {
        throw new RangeError(`MCP ${contract.label} catalogue exceeded its page limit`);
      }
    }

    this.#assertCurrent(active);
    this.#checkDiscovery(discovery);
    if (state.revision !== revision)
      throw new CatalogueInvalidatedError(
        `MCP ${CATALOGUE_FAMILIES[family].label} list changed during refresh`,
      );
    state.entries = Object.freeze(entries);
    if (family === "resources" && active.subscribe) {
      for (const entry of entries) {
        if (entry.provenance.family !== "resources") continue;
        const uri = entry.provenance.uri;
        if (active.subscriptions.has(uri)) continue;
        if (active.subscriptions.size >= MAX_CATALOGUE_ITEMS)
          throw new RangeError("MCP resource subscription capacity exceeded");
        const id = randomUUID();
        const result = deferred<CatalogueResponse>();
        const pending: PendingRequest = { id, result };
        const transport = active.transport;
        if (!transport) throw new Error("MCP transport unavailable");
        active.pending = pending;
        await transport.send(encodeRpcRequest("resources/subscribe", id, { uri }));
        const response = await result.promise;
        this.#assertCurrent(active);
        if ("error" in response) throw new Error("MCP resource subscription refused");
        active.subscriptions.add(uri);
      }
      if (state.revision !== revision)
        throw new CatalogueInvalidatedError("MCP resource changed during subscription");
    }
    this.#notify(active.entries);
    this.#assertCurrent(active);
    if (state.revision !== revision)
      throw new CatalogueInvalidatedError(
        `MCP ${CATALOGUE_FAMILIES[family].label} list changed during refresh`,
      );
    return state.entries;
  }

  async #requestPage(
    active: ActiveCatalogue,
    cursor: string | undefined,
    discovery: DiscoveryBudget,
  ): Promise<CatalogueResponse> {
    this.#assertCurrent(active);
    this.#checkDiscovery(discovery);
    if (!active.ready || !active.transport || active.pending)
      throw new Error("MCP catalogue already has a pending request");
    const id = randomUUID();
    const frame = encodeRpcRequest(
      discovery.method,
      id,
      cursor === undefined ? undefined : { cursor },
    );
    this.#countDiscoveryFrame(discovery, frame);
    const result = deferred<CatalogueResponse>();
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
    let receivedFrames = 0;
    try {
      while (this.#isCurrent(active)) {
        if (!active.transport) return;
        const frame = await active.transport.receive();
        if (!this.#isCurrent(active)) return;
        const discovery = active.discovery ?? active.invocation;
        if (discovery) this.#countDiscoveryFrame(discovery, frame);
        // Idle peer traffic must also yield while a completion is being journaled.
        if (++receivedFrames % DISCOVERY_YIELD_INTERVAL === 0) {
          await yieldToEventLoop();
          if (!this.#isCurrent(active)) return;
          if (discovery) this.#checkDiscovery(discovery);
        }
        const message = parseRpcEnvelope(frame);
        if (message.kind === "response") {
          const pending = active.pending;
          if (!pending) continue;
          if (message.id !== pending.id || typeof message.id !== typeof pending.id) {
            throw new TypeError("JSON-RPC response ID mismatch");
          }
          if (pending.invocationFamily && !("error" in message)) {
            if (
              pending.invocationFamily === "tools" &&
              ["2024-11-05", "2025-03-26"].includes(active.scope.protocolVersion ?? "") &&
              object(message.result) &&
              Object.hasOwn(message.result as ControlObject, "structuredContent")
            )
              throw new TypeError(
                "Structured MCP tool output requires revision 2025-06-18 or newer",
              );
            const value =
              pending.invocationFamily === "tools"
                ? toolCallResult(message.result)
                : contextCallResult(pending.invocationFamily, message.result);
            if (discovery) this.#checkDiscovery(discovery);
            if (value) pending.acceptedInvocationResult = value;
          }
          delete active.pending;
          pending.result.resolve(message);
          continue;
        }
        if (message.kind === "request") {
          if (!active.transport) return;
          await answerServerRequest({
            transport: active.transport,
            message,
            client: active.scope.client,
            signal: active.controller.signal,
            wait: active.wait,
            budget: discovery,
          });
          continue;
        }
        if (message.kind === "notification") {
          let changed = false;
          const updatedUri = object(message.params)?.["uri"];
          if (
            message.method === "notifications/resources/updated" &&
            active.subscribe &&
            typeof updatedUri === "string" &&
            active.subscriptions.has(updatedUri)
          ) {
            const state = this.#state(active, "resources");
            state.revision++;
            delete state.entries;
            changed = true;
          }
          for (const family of Object.keys(CATALOGUE_FAMILIES) as CurrentMcpCatalogueFamily[]) {
            const state = this.#state(active, family);
            if (message.method === CATALOGUE_FAMILIES[family].listChanged && state.listChanged) {
              state.revision++;
              delete state.entries;
              changed = true;
            }
          }
          if (changed) this.#notify(active.entries);
          continue;
        }
        throw new TypeError("MCP server sent an unmatched JSON-RPC error");
      }
    } catch (error) {
      if (this.#active === active) this.#fail(active, error);
    }
  }

  async #withTimeout<T>(
    active: ActiveCatalogue,
    work: Promise<T>,
    method: string = CATALOGUE_FAMILIES[this.#family].method,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      const arm = (): void => {
        const seen = active.wait.epoch;
        timer = setTimeout(() => {
          if (active.wait.busy || active.wait.epoch !== seen) return arm();
          const error = new Error(`MCP ${method} timed out`);
          this.#fail(active, error);
          reject(error);
        }, active.timeoutMs);
      };
      arm();
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  #checkDiscovery(discovery: DiscoveryBudget): void {
    if (performance.now() >= discovery.deadline) {
      throw new Error(`MCP ${discovery.method} timed out`);
    }
  }

  #countDiscoveryFrame(discovery: DiscoveryBudget, frame: Uint8Array): void {
    this.#checkDiscovery(discovery);
    if (++discovery.frames > MAX_DISCOVERY_FRAMES) {
      throw new RangeError(`MCP ${discovery.method} exceeded its frame limit`);
    }
    if (frame.byteLength > MAX_CONTROL_FRAME_BYTES) {
      throw new RangeError(`MCP ${discovery.method} frame exceeded its byte limit`);
    }
    discovery.bytes += frame.byteLength;
    if (discovery.bytes > MAX_CATALOGUE_BYTES) {
      throw new RangeError(`MCP ${discovery.method} exchange exceeded its byte limit`);
    }
  }

  #authorized(scope: CurrentMcpCatalogueScope): boolean {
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
        new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is no longer authorized`,
        ),
      );
      if (closeError) this.#report(closeError);
      return false;
    }
    return true;
  }

  #assertCurrent(active: ActiveCatalogue): void {
    if (!this.#isCurrent(active)) {
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
      );
    }
  }

  #stop(active: ActiveCatalogue, reason: Error): Error | undefined {
    if (this.#active !== active) return undefined;
    this.#active = undefined;
    active.revision++;
    active.ready = false;
    delete active.discovery;
    delete active.entries;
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

  #notify(entries: readonly CurrentMcpCatalogueEntry[] | undefined): void {
    try {
      this.#onChange(entries as readonly CurrentMcpCatalogueEntry<F>[] | undefined);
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
