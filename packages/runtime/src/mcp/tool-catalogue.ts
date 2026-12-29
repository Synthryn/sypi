import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../protocol/src/session-contract.ts";
import {
  initializeCurrentMcp,
  type CurrentMcpTransport,
  type McpProtocolVersion,
  MCP_SESSION_RESTARTED,
} from "./current-lifecycle.ts";
import { deferred, isMcpNotice, McpHttpConnectionError } from "./http-transport-shared.ts";
import type {
  CurrentMcpContextInvocation,
  CurrentMcpInvocationResult,
  CurrentMcpToolInvocation,
} from "./invocation.ts";
import { answerServerRequest, ClientWait, type McpClientHandlers } from "./client-requests.ts";
import {
  object,
  catalogueDescriptor,
  catalogueEntry,
  freezeMetadata,
  contextCallResult,
  toolCallResult,
} from "./catalogue-validation.ts";
import {
  type PendingRequest,
  type DiscoveryBudget,
  type CatalogueState,
  type ActiveCatalogue,
  CatalogueInvalidatedError,
  asError,
  managedTransport,
  validTimeout,
  CATALOGUE_FAMILIES,
  type CatalogueResponse,
} from "./catalogue-state.ts";

const MAX_CATALOGUE_PAGES = 32;
const MAX_CATALOGUE_ITEMS = 500;
const MAX_CATALOGUE_BYTES = 4 * MAX_CONTROL_FRAME_BYTES;
const MAX_DISCOVERY_FRAMES = 256;
const MAX_LISTING_RETRIES = 3;
const LIST_CHANGED_DELAY_MS = 250;
const CANCEL_NOTICE_MS = 500;
export const MAX_CALL_TIMEOUT_MS = 10 * 60_000;
/** Progress extends a call's time limit, up to this many times the limit. */
export const PROGRESS_CEILING = 10;
const DISCOVERY_YIELD_INTERVAL = 16;

export type CurrentMcpCatalogueFamily = "tools" | "resources" | "resourceTemplates" | "prompts";
export type CurrentMcpContextFamily = "resources" | "prompts";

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
  /** The user chose the revision: a counter-offer is refused. */
  readonly exactProtocolVersion?: boolean;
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
  /** The start-up and listing limit. */
  readonly timeoutMs?: number;
  /** The limit for one call, restarted by each progress notice; the start-up limit when unset. */
  readonly callTimeoutMs?: number;
  /** What this client offers the server and answers for it; without it the server is offered nothing. */
  readonly client?: McpClientHandlers;
}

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

  /** The server changed its list and the new one is not in yet: old entries are not callable. */
  get stale(): boolean {
    return this.#active !== undefined && this.#state(this.#active, this.#family).stale === true;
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
      !this.#state(active, family).stale &&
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
    const frame = encodeRpcRequest(method, id, { ...params, _meta: { progressToken: id } });
    const result = deferred<CatalogueResponse>();
    const limit = active.callTimeoutMs;
    const started = performance.now();
    const budget: DiscoveryBudget = { method, deadline: started + limit, frames: 0, bytes: 0 };
    const pending: PendingRequest = {
      id,
      result,
      invocationFamily: family,
      progress: () => {
        budget.deadline = Math.min(performance.now() + limit, started + limit * PROGRESS_CEILING);
      },
    };
    void result.promise.catch(() => {});
    // Cancellation is best effort, never evidence that a remote effect rolled back.
    const cancel = async (reason: string): Promise<void> => {
      await active.transport
        ?.send(encodeRpcNotification("notifications/cancelled", { requestId: id, reason }))
        .catch(() => {});
    };
    const abort = () => {
      void cancel("User cancelled invocation");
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
      await this.#withTimeout(active, Promise.all([send, result.promise]), budget, () =>
        cancel("Invocation timed out"),
      );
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
      callTimeoutMs: validTimeout(
        selectedScope.callTimeoutMs ?? selectedScope.timeoutMs,
        MAX_CALL_TIMEOUT_MS,
      ),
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
        throw this.#notCurrent();
      }
      active.transport = wrapped.transport;
      active.closeTransport = wrapped.close;
      this.#assertCurrent(active);
      const initialization = await initializeCurrentMcp(active.transport, {
        ...(selectedScope.exactProtocolVersion ? { exactProtocolVersion: true } : {}),
        ...(selectedScope.protocolVersion === undefined
          ? {}
          : { protocolVersion: selectedScope.protocolVersion }),
        signal: active.controller.signal,
        timeoutMs: active.timeoutMs,
        ...(selectedScope.client ? { clientCapabilities: selectedScope.client.capabilities } : {}),
      });
      this.#assertCurrent(active);
      active.revisionName = initialization.protocolVersion;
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

  /** Refreshes metadata; a list-changed notice also does this for the primary family. */
  refresh(): Promise<readonly CurrentMcpCatalogueEntry<F>[]> {
    const active = this.#active;
    if (!active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(this.#notCurrent());
    }
    return this.#refresh(active) as Promise<readonly CurrentMcpCatalogueEntry<F>[]>;
  }

  #refresh(
    active: ActiveCatalogue,
    family: CurrentMcpCatalogueFamily = this.#family,
  ): Promise<readonly CurrentMcpCatalogueEntry[]> {
    if (this.#active !== active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(this.#notCurrent());
    }
    const state = this.#state(active, family);
    if (active.invocation) {
      return Promise.reject(new Error("MCP catalogue already has an invocation exchange"));
    }
    if (active.refresh) {
      if (active.refreshFamily !== family)
        return Promise.reject(new Error("MCP catalogue discovery is busy"));
      // It lists again itself when the list changes under it, so it is current for this caller too.
      return active.refresh;
    }

    if (!state.supported) {
      state.entries = Object.freeze([]);
      return Promise.resolve(state.entries);
    }
    const request: Promise<readonly CurrentMcpCatalogueEntry[]> = this.#listUntilSettled(
      active,
      family,
    )
      .catch((error: unknown) => {
        if (!(error instanceof CatalogueInvalidatedError) && this.#active === active) {
          this.#fail(active, error);
        }
        throw error;
      })
      .finally(() => {
        if (active.refresh === request) {
          delete active.refresh;
          delete active.refreshFamily;
        }
      });
    active.refresh = request;
    active.refreshFamily = family;
    return request;
  }

  /** Lists again, a bounded number of times, when the list changes while it is being read. */
  async #listUntilSettled(
    active: ActiveCatalogue,
    family: CurrentMcpCatalogueFamily,
  ): Promise<readonly CurrentMcpCatalogueEntry[]> {
    for (let retry = 0; ; retry++) {
      const revision = this.#state(active, family).revision;
      const discovery: DiscoveryBudget = {
        method: CATALOGUE_FAMILIES[family].method,
        deadline: performance.now() + active.timeoutMs,
        frames: 0,
        bytes: 0,
      };
      active.discovery = discovery;
      try {
        return await this.#withTimeout(
          active,
          this.#loadEntries(active, family, revision, discovery),
          discovery,
        );
      } catch (error) {
        if (
          !(error instanceof CatalogueInvalidatedError) ||
          retry >= MAX_LISTING_RETRIES ||
          this.#active !== active
        )
          throw error;
      } finally {
        if (active.discovery === discovery) delete active.discovery;
      }
    }
  }

  #scheduleRefresh(active: ActiveCatalogue): void {
    clearTimeout(active.refreshTimer);
    active.refreshTimer = setTimeout(() => {
      if (this.#active !== active || !this.#isCurrent(active) || !active.stale) return;
      if (active.refresh || active.invocation || active.pending)
        return this.#scheduleRefresh(active);
      // A failure has already stopped the catalogue and been reported.
      this.#refresh(active).catch(() => {});
    }, LIST_CHANGED_DELAY_MS);
    active.refreshTimer.unref();
  }

  /** The server's list for a family changed, or may have: old entries must not be called. */
  #invalidate(active: ActiveCatalogue, family: CurrentMcpCatalogueFamily): void {
    const state = this.#state(active, family);
    state.revision++;
    // The tool list keeps its old entries until the new one is in.
    if (family === "tools" && this.#family === "tools" && state.entries) {
      state.stale = true;
      this.#scheduleRefresh(active);
    } else delete state.entries;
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
          ["2024-11-05", "2025-03-26"].includes(active.revisionName ?? "") &&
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
    state.stale = false;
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
      const [, response] = await Promise.all([send, result.promise]);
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
        const message = parseRpcEnvelope(frame);
        // Log and progress notices are not part of a reply and use none of its allowance.
        if (discovery && !isMcpNotice(message)) this.#countDiscoveryFrame(discovery, frame);
        // Idle peer traffic must also yield while a completion is being journaled.
        if (++receivedFrames % DISCOVERY_YIELD_INTERVAL === 0) {
          await yieldToEventLoop();
          if (!this.#isCurrent(active)) return;
          if (discovery) this.#checkDiscovery(discovery);
        }
        if (message.kind === "response") {
          const pending = active.pending;
          if (!pending) continue;
          if (message.id !== pending.id || typeof message.id !== typeof pending.id) {
            throw new TypeError("JSON-RPC response ID mismatch");
          }
          if (pending.invocationFamily && "error" in message) {
            // A refusal is an answer: the model gets the server's message, not an unknown outcome.
            pending.acceptedInvocationResult = {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `MCP error ${message.error.code}: ${message.error.message}`,
                },
              ],
            };
          } else if (pending.invocationFamily && "result" in message) {
            if (
              pending.invocationFamily === "tools" &&
              ["2024-11-05", "2025-03-26"].includes(active.revisionName ?? "") &&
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
          const restarted = message.method === MCP_SESSION_RESTARTED;
          if (restarted) active.subscriptions.clear();
          if (message.method === "notifications/progress") {
            const token = object(message.params)?.["progressToken"];
            if (active.pending && token === active.pending.id) active.pending.progress?.();
            continue;
          }
          if (
            message.method === "notifications/resources/updated" &&
            active.subscribe &&
            typeof updatedUri === "string" &&
            active.subscriptions.has(updatedUri)
          ) {
            this.#invalidate(active, "resources");
            changed = true;
          }
          for (const family of Object.keys(CATALOGUE_FAMILIES) as CurrentMcpCatalogueFamily[]) {
            const state = this.#state(active, family);
            if (
              (restarted && state.supported) ||
              (message.method === CATALOGUE_FAMILIES[family].listChanged && state.listChanged)
            ) {
              this.#invalidate(active, family);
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
    budget: DiscoveryBudget,
    cancel?: () => Promise<void>,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      const expire = (): void => {
        const error = new Error(`MCP ${budget.method} timed out`);
        this.#fail(active, error);
        reject(error);
      };
      const arm = (delay: number): void => {
        const seen = active.wait.epoch;
        const armed = budget.deadline;
        timer = setTimeout(() => {
          // Time spent waiting for the user, or a later deadline from progress, starts over.
          if (active.wait.busy || active.wait.epoch !== seen) return arm(delay);
          if (budget.deadline > armed) return arm(budget.deadline - performance.now());
          if (!cancel) return expire();
          // The notice gets a moment to leave before the transport is closed.
          timer = setTimeout(expire, CANCEL_NOTICE_MS);
          void cancel().finally(() => {
            clearTimeout(timer);
            expire();
          });
        }, delay);
      };
      arm(Math.max(1, budget.deadline - performance.now()));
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

  #notCurrent(): Error {
    return new Error(
      `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
    );
  }

  #assertCurrent(active: ActiveCatalogue): void {
    if (!this.#isCurrent(active)) throw this.#notCurrent();
  }

  #stop(active: ActiveCatalogue, reason: Error): Error | undefined {
    if (this.#active !== active) return undefined;
    this.#active = undefined;
    active.revision++;
    active.ready = false;
    clearTimeout(active.refreshTimer);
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
