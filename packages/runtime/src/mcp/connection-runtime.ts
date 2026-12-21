import { version } from "../package-version.ts";
import type { SharedMcpConnections } from "./shared-connections.ts";
import type { CachedContextEntry, Connection, ContextSnapshot } from "./connection-types.ts";
import { configureMcpDiscovery } from "./discovery.ts";
import { foldLargeMcpServer } from "./fold.ts";
import type { McpClientHandlers } from "./client-requests.ts";
import {
  cleanMcpInstructions,
  composeMcpInstructions,
  composeMcpInstructionsNotice,
} from "./instructions.ts";
import type { McpCredential } from "./credentials.ts";
import { prepareModernHttpGeneration } from "./modern-http-generation.ts";
import { ModernToolCatalogue } from "./modern-tool-catalogue.ts";
import { DEFAULT_MCP_PROTOCOL_VERSION } from "./current-lifecycle.ts";
import { randomUUID } from "node:crypto";
import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";
import type { McpContextEntry, McpContextPage } from "../../../protocol/src/mcp-context.ts";
import { ModernContextCatalogue } from "./modern-context-catalogue.ts";
import { listenModernMcp } from "./modern-listener.ts";
import { batchNotifications } from "./notification-batch.ts";
import { digest, mcpContextDeclarationBinding } from "./context-consent.ts";
import type { SelectedMcpContext } from "./context-operation.ts";
import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { OwnedSession } from "../commands/process-runner.ts";
import type { ManagedFileExecution } from "../tools/managed-files/types.ts";
import {
  filterMcpTools,
  type EffectiveMcpSettings,
  type McpServerSetting,
  type McpServerProtocolVersion,
} from "./settings.ts";
import {
  CurrentMcpCatalogue,
  type CurrentMcpCatalogueEntry,
  type CurrentMcpContextFamily,
} from "./tool-catalogue.ts";
import { createLegacySseTransport } from "./legacy-sse-transport.ts";
import { createStatelessHttpTransport } from "./streamable-http-transport.ts";
import { openMcpStdioTransport } from "./stdio-transport.ts";
import { preparePinnedMcpFetch } from "./pinned-http.ts";

const key = (profileId: string, serverId: string): string => JSON.stringify([profileId, serverId]);

export interface McpConnectionStatus {
  readonly serverId: string;
  readonly profileId: string;
  readonly status: "connecting" | "connected" | "disconnected" | "unavailable";
  readonly tools: number;
  /** Names of the tools the server offers, as the server calls them; empty until connected. */
  readonly toolNames: readonly string[];
  /** Tools the server offers that the include/exclude setting keeps from the model. */
  readonly hiddenTools: readonly string[];
  readonly commandOutcome: "not-applicable" | "not-started" | "running" | "completed" | "unknown";
  readonly protocolVersion: McpServerProtocolVersion;
  readonly excludedTools: readonly string[];
  readonly stalePinnedTools: readonly string[] | null;
}

const CONTEXT_FAMILIES = ["resources", "prompts"] as const;
interface McpConnectionRuntimeOptions {
  readonly workspaceIdentity: string;
  readonly settings: (profileId: string) => EffectiveMcpSettings;
  readonly credential?: (profileId: string, server: McpServerSetting) => McpCredential | undefined;
  readonly fetch?: (input: string, init: RequestInit) => Promise<Response>;
  /** Read when a connection starts or re-discovers, so a changed setting applies to the next one. */
  readonly budget?: () => McpBudget;
  /** Minutes a connected server may sit unused before it is stopped; 0 or absent never stops one. Read on each use. */
  readonly idleStopMinutes?: () => number;
  /** A server with more tools than this is folded into one tool for the model; 0 or absent never folds. Read on each selection. */
  readonly foldThreshold?: () => number;
  /** The registry to share connections through, or undefined to give each runtime its own. Read on each connect. */
  readonly shared?: () => SharedMcpConnections | undefined;
  /** Whether a current-protocol server's change notices are acted on, and how long a burst is gathered first. */
  readonly notifications?: () => { readonly enabled: boolean; readonly debounceMs: number };
  /** The client side of a connection to a current-protocol server; without it the server is offered nothing. */
  readonly client?: (profileId: string, server: McpServerSetting) => McpClientHandlers;
  readonly launch: (input: {
    readonly profileId: string;
    readonly server: McpServerSetting & {
      readonly transport: Extract<McpServerSetting["transport"], { readonly kind: "stdio" }>;
    };
    readonly signal: AbortSignal;
    readonly isCurrent: () => boolean;
    readonly onStdout: (chunk: Buffer) => void;
  }) => Promise<{
    readonly session: OwnedSession;
    readonly env?: Readonly<Record<string, string>>;
    readonly settled: Promise<"completed" | "unknown">;
  }>;
}

const EMPTY_EXCLUDED_TOOLS: readonly string[] = Object.freeze([]);

/** How long a server may take to answer a request, and how long an HTTP session may live, in ms. */
export interface McpBudget {
  readonly connectMs: number;
  readonly sessionMs: number;
}
export const DEFAULT_MCP_BUDGET: McpBudget = Object.freeze({
  connectMs: 10_000,
  sessionMs: 30 * 60_000,
});
const httpLimits = (budget: McpBudget) => ({
  maxResponseBytes: 4 * 1024 * 1024,
  maxSseEventBytes: 4 * 1024 * 1024,
  maxSseLineBytes: 1024 * 1024,
  maxQueuedFrames: 256,
  maxQueuedBytes: 8 * 1024 * 1024,
  maxReceivedFrames: 16384,
  maxReceivedBytes: 64 * 1024 * 1024,
  maxActiveRequests: 16,
  maxLifetimeMs: budget.sessionMs,
});

/** Only the private user Connect action calls connect. Reading/saving settings never does. */
export class McpConnectionRuntime {
  readonly #connections = new Map<string, Connection>();
  /** This runtime's own client side of each connection it holds. */
  readonly #clients = new WeakMap<Connection, McpClientHandlers>();
  /** Servers stopped for being idle; a later message starts them again. */
  readonly #parked = new Set<string>();
  /** What each profile's request was last told about each server's instructions. */
  readonly #announced = new Map<string, Map<string, string>>();
  readonly #input: McpConnectionRuntimeOptions;
  constructor(input: McpConnectionRuntimeOptions) {
    this.#input = input;
  }

  /** The global budget, with the server's own timeout in place of the connect/request limit. */
  #budget(profileId: string, serverId: string): McpBudget {
    const base = this.#input.budget?.() ?? DEFAULT_MCP_BUDGET;
    const seconds = this.#input.settings(profileId).servers[serverId]?.definition.timeoutSeconds;
    return seconds === undefined ? base : { ...base, connectMs: seconds * 1000 };
  }

  #current(connection: Connection): boolean {
    if (connection.controller.signal.aborted) return false;
    try {
      const current = this.#input.settings(connection.profileId).servers[connection.serverId]
        ?.definition;
      return (
        current?.enabled === true &&
        this.#input.credential?.(connection.profileId, current)?.revision ===
          connection.credential?.revision &&
        JSON.stringify(current.transport) === connection.transportBinding
      );
    } catch {
      return false;
    }
  }

  /** A shared connection stays authorized while any holder's settings still allow it; the creator's alone must not decide. */
  #live(connection: Connection): boolean {
    const holders = connection.shared?.holders(connection);
    // An idle-parked connection with no holder awaits a rejoin and stays as it was.
    return holders?.length
      ? holders.some((holder) => holder.#current(connection))
      : holders
        ? true
        : this.#current(connection);
  }

  /** Answers a shared connection's server requests through a holder still attached, not the one that opened it. */
  #routed(connection: Connection, own: McpClientHandlers): McpClientHandlers {
    const holder = () =>
      (connection.shared?.holders(connection) ?? []).flatMap((item) => {
        const client = item.#clients.get(connection);
        return client ? [client] : [];
      })[0] ?? own;
    return {
      capabilities: own.capabilities,
      sharesRoots: () => holder().sharesRoots(),
      handle: (method, params, signal) => holder().handle(method, params, signal),
    };
  }

  status(profileId: string): readonly McpConnectionStatus[] {
    return Object.entries(this.#input.settings(profileId).servers).map(
      ([serverId, { definition }]) => {
        const connection = this.#connections.get(key(profileId, serverId));
        const current = connection !== undefined && this.#current(connection);
        const contexts = connection === undefined ? undefined : this.#contextCatalogue(connection);
        const allEntries = current ? connection.catalogue?.entries : undefined;
        const visible = new Set(
          filterMcpTools(allEntries?.map((entry) => entry.provenance.name) ?? [], definition.tools),
        );
        const entries = allEntries?.filter((entry) => visible.has(entry.provenance.name));
        const discovery = definition.discovery;
        return {
          profileId,
          serverId,
          status:
            !connection || !current
              ? "disconnected"
              : connection.status === "connected" &&
                  !connection.catalogue?.entries &&
                  !contexts?.supportsFamily("resources") &&
                  !contexts?.supportsFamily("prompts")
                ? "unavailable"
                : connection.status,
          tools: entries?.length ?? 0,
          toolNames: entries ? entries.map((entry) => entry.provenance.name) : [],
          hiddenTools: allEntries
            ? allEntries
                .filter((entry) => !visible.has(entry.provenance.name))
                .map((entry) => entry.provenance.name)
            : [],
          protocolVersion:
            connection?.protocolVersion ??
            definition.transport.protocolVersion ??
            DEFAULT_MCP_PROTOCOL_VERSION,
          excludedTools: connection?.excludedTools ?? EMPTY_EXCLUDED_TOOLS,
          stalePinnedTools:
            discovery?.strategy !== "pinned"
              ? []
              : entries
                ? discovery.tools.filter(
                    (name) => !entries.some((entry) => entry.provenance.name === name),
                  )
                : null,
          commandOutcome:
            connection?.commandOutcome ??
            (definition.transport.kind === "stdio" ? "not-started" : "not-applicable"),
        };
      },
    );
  }

  #touch(connection: Connection): void {
    connection.lastUsed = Date.now();
  }

  #armIdle(connection: Connection, delayMs?: number): void {
    clearTimeout(connection.idleTimer);
    const minutes = this.#input.idleStopMinutes?.() ?? 0;
    if (!(minutes > 0)) return;
    const window = minutes * 60_000;
    connection.idleTimer = setTimeout(() => this.#idleCheck(connection, window), delayMs ?? window);
    connection.idleTimer.unref();
  }

  #idleCheck(connection: Connection, window: number): void {
    if (connection.status !== "connected" || connection.controller.signal.aborted) return;
    // A call, refresh or context read in flight is use: the server is never stopped under it.
    if (
      connection.pending ||
      connection.refreshing ||
      connection.contextPending ||
      connection.catalogue?.isBusy ||
      connection.contextCatalogue?.isBusy
    )
      this.#touch(connection);
    const remaining = connection.lastUsed + window - Date.now();
    if (remaining > 0) return this.#armIdle(connection, remaining);
    const id = key(connection.profileId, connection.serverId);
    const registry = connection.shared;
    if (!registry && this.#connections.get(id) !== connection) return;
    // Every holder is parked, so each one's next message starts the server again.
    const holders = registry?.holders(connection) ?? [this];
    const stopped = registry
      ? this.#teardown(connection)
      : this.disconnect(connection.profileId, connection.serverId);
    void stopped.finally(() => {
      for (const holder of holders) holder.#parked.add(id);
    });
  }

  /** Reconnects the profile's idle-stopped servers and counts the new message as use of the rest. */
  async wake(profileId: string): Promise<void> {
    const woken: Promise<void>[] = [];
    for (const item of this.#connections.values())
      if (item.profileId === profileId && item.status === "connected") this.#touch(item);
    for (const id of this.#parked) {
      const connection = this.#connections.get(id);
      if (!connection || connection.profileId !== profileId) continue;
      this.#parked.delete(id);
      woken.push(
        this.connect(profileId, connection.serverId, new AbortController().signal).catch(() => {}),
      );
    }
    await Promise.all(woken);
  }

  async connect(profileId: string, serverId: string, requestSignal: AbortSignal): Promise<void> {
    if (requestSignal.aborted) throw new Error("MCP connection requester closed");
    const previous = this.#connections.get(key(profileId, serverId));
    if (
      previous &&
      this.#current(previous) &&
      previous.status === "connected" &&
      previous.catalogue?.entries
    )
      return;
    if (previous?.status === "connecting") throw new Error("MCP connection is already pending");
    if (previous) await this.disconnect(profileId, serverId);
    if (requestSignal.aborted) throw new Error("MCP connection requester closed");
    const definition = this.#input.settings(profileId).servers[serverId]?.definition;
    if (!definition?.enabled) throw new Error("MCP server is absent or disabled");
    if (
      [...this.#connections.values()].filter((item) => !item.controller.signal.aborted).length >= 8
    )
      throw new Error("MCP runtime connection capacity is eight");
    const protocolVersion = definition.transport.protocolVersion ?? DEFAULT_MCP_PROTOCOL_VERSION;
    if (protocolVersion === "2026-07-28" && definition.transport.kind !== "remote")
      throw new Error("Current-era stdio is not supported; no process was launched");
    const credential = this.#input.credential?.(profileId, definition);
    const identity = `sha256:${digest([this.#input.workspaceIdentity, profileId, serverId, definition.transport, credential?.revision ?? "anonymous"])}`;
    const registry = this.#input.shared?.();
    const joined = registry?.find(identity);
    if (registry && joined) {
      registry.hold(joined, this);
      const client = this.#input.client?.(profileId, definition);
      if (client) this.#clients.set(joined, client);
      this.#connections.set(key(profileId, serverId), joined);
      await joined.pending;
      this.#parked.delete(key(profileId, serverId));
      this.#touch(joined);
      return;
    }
    const connection: Connection = {
      profileId,
      serverId,
      transportBinding: JSON.stringify(definition.transport),
      protocolVersion,
      identity,
      controller: new AbortController(),
      transport: definition.transport,
      credential,
      catalogue:
        protocolVersion === "2026-07-28"
          ? undefined
          : new CurrentMcpCatalogue("tools", { allowContextOnly: true }),
      discoveryGeneration: 0,
      lastUsed: Date.now(),
      refreshing: false,
      contextPending: false,
      excludedTools: EMPTY_EXCLUDED_TOOLS,
      status: "connecting",
      commandOutcome: definition.transport.kind === "stdio" ? "not-started" : "not-applicable",
      cleanup: Promise.resolve(),
    };
    this.#connections.set(key(profileId, serverId), connection);
    registry?.add(connection, this);
    const current = () => this.#live(connection);
    const cancelRequest = () => {
      if (connection.status === "connecting")
        connection.controller.abort(new Error("MCP connection requester closed"));
    };
    requestSignal.addEventListener("abort", cancelRequest, { once: true });
    if (requestSignal.aborted) cancelRequest();
    const budget = this.#budget(profileId, serverId);
    const pending = (async () => {
      try {
        if (definition.transport.kind === "remote") {
          connection.fetch =
            this.#input.fetch ??
            (await preparePinnedMcpFetch(
              definition.transport.url,
              definition.transport.allowPrivateAddresses === true,
              connection.controller.signal,
            ));
        }
        if (protocolVersion === "2026-07-28") await this.#loadModern(connection, budget);
        else {
          const catalogue = connection.catalogue;
          if (!(catalogue instanceof CurrentMcpCatalogue))
            throw new Error("Legacy catalogue is unavailable");
          const client = this.#input.client?.(profileId, definition);
          if (client) {
            this.#clients.set(connection, client);
            connection.client = registry ? this.#routed(connection, client) : client;
          }
          await catalogue.enable({
            ...(connection.client ? { client: connection.client } : {}),
            protocolVersion,
            source: serverId,
            context: profileId,
            account: "user-configured",
            version: protocolVersion,
            generation: connection.identity,
            serverIdentity: connection.identity,
            enabled: true,
            signal: connection.controller.signal,
            isCurrentAuthority: current,
            timeoutMs: budget.connectMs,
            createTransport: async (signal) => {
              if (definition.transport.kind === "remote") {
                if (!connection.fetch) throw new Error("MCP destination is not prepared");
                const options:
                  | Parameters<typeof createLegacySseTransport>[0]
                  | Parameters<typeof createStatelessHttpTransport>[0] = {
                  protocolVersion,
                  endpoint: definition.transport.url,
                  fetch: connection.fetch,
                  ...(connection.credential
                    ? { authentication: connection.credential.authentication }
                    : {}),
                  signal,
                  isCurrentAuthority: current,
                  limits: httpLimits(budget),
                };
                return options.protocolVersion === "2024-11-05"
                  ? createLegacySseTransport(options)
                  : createStatelessHttpTransport(options);
              }
              const transport = openMcpStdioTransport({
                launch: async (onStdout, launchSignal) => {
                  const abort = () => transport.close();
                  signal.addEventListener("abort", abort, { once: true });
                  try {
                    if (signal.aborted) throw new Error("MCP connection cancelled");
                    const owned = await this.#input.launch({
                      profileId,
                      server: {
                        ...definition,
                        transport: definition.transport as Extract<
                          McpServerSetting["transport"],
                          { kind: "stdio" }
                        >,
                      },
                      signal: launchSignal,
                      isCurrent: current,
                      onStdout,
                    });
                    connection.commandOutcome = "running";
                    if (owned.env) connection.env = owned.env;
                    connection.cleanup = Promise.all([
                      owned.session.completed.then((result) => {
                        if (result.cleanup.status !== "complete")
                          throw new Error("MCP process cleanup is incomplete");
                        return undefined;
                      }),
                      owned.settled.then((outcome) => {
                        connection.commandOutcome = outcome;
                        return undefined;
                      }),
                    ])
                      .then(() => undefined)
                      .finally(() => signal.removeEventListener("abort", abort));
                    void connection.cleanup.catch(() => {});
                    return owned.session;
                  } catch (error) {
                    signal.removeEventListener("abort", abort);
                    throw error;
                  }
                },
              });
              // Command approval may wait for a person; protocol timeouts start after it.
              await transport.ready;
              return transport;
            },
          });
        }
        if (!current()) throw new Error("MCP configuration changed during connection");
        connection.status = "connected";
        const resources = connection.modernGeneration?.capabilities["resources"];
        if (
          (connection.catalogue instanceof CurrentMcpCatalogue &&
            connection.catalogue.supportsResourceSubscription) ||
          (resources !== null &&
            typeof resources === "object" &&
            !Array.isArray(resources) &&
            "subscribe" in resources &&
            resources["subscribe"] === true)
        )
          await this.pageContexts(profileId, serverId);
      } catch (error) {
        connection.status = "unavailable";
        if (connection.catalogue instanceof CurrentMcpCatalogue) connection.catalogue.disable();
        connection.controller.abort();
        await connection.cleanup;
        throw error;
      }
    })();
    connection.pending = pending;
    try {
      await pending;
    } finally {
      requestSignal.removeEventListener("abort", cancelRequest);
      delete connection.pending;
    }
    this.#parked.delete(key(profileId, serverId));
    this.#touch(connection);
    this.#armIdle(connection);
  }

  async #loadModern(
    connection: Connection,
    budget = this.#budget(connection.profileId, connection.serverId),
  ): Promise<void> {
    connection.stopListening?.();
    delete connection.stopListening;
    if (connection.transport.kind !== "remote") throw new Error("Current-era MCP requires HTTP");
    if (!connection.fetch) throw new Error("MCP destination is not prepared");
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(new Error("MCP discovery timed out")),
      budget.connectMs,
    );
    try {
      const generation = await prepareModernHttpGeneration({
        protocolVersion: "2026-07-28",
        endpoint: connection.transport.url,
        fetch: connection.fetch,
        ...(connection.credential ? { authentication: connection.credential.authentication } : {}),
        clientInfo: { name: "SyPi", version: version() },
        signal: AbortSignal.any([connection.controller.signal, timeout.signal]),
        isCurrentAuthority: () => this.#live(connection),
        limits: httpLimits(budget),
      });
      if (
        !generation.toolsSupported &&
        !CONTEXT_FAMILIES.some((family) => {
          const capability = generation.capabilities[family];
          return (
            capability !== null && typeof capability === "object" && !Array.isArray(capability)
          );
        })
      )
        throw new Error("MCP server did not advertise tools resources or prompts");
      if (!this.#current(connection)) throw new Error("MCP configuration changed during discovery");
      const revision = connection.discoveryGeneration + 1;
      const scope = {
        source: connection.serverId,
        context: connection.profileId,
        account: "user-configured",
        version: "2026-07-28",
        generation: `${connection.identity}:${revision}`,
        serverIdentity: connection.identity,
        enabled: true,
        signal: connection.controller.signal,
        isCurrentAuthority: () =>
          this.#live(connection) && connection.modernGeneration === generation,
        timeoutMs: budget.connectMs,
      };
      const catalogue = new ModernToolCatalogue(generation, scope);
      const contexts = new ModernContextCatalogue(generation, scope);
      connection.modernGeneration = generation;
      connection.catalogue = catalogue;
      connection.contextCatalogue = contexts;
      delete connection.contexts;
      connection.discoveryGeneration = revision;
      connection.excludedTools = generation.excludedTools;
      await this.#listenModern(connection, []);
    } finally {
      clearTimeout(timer);
    }
  }

  async #listenModern(connection: Connection, resources: readonly string[]): Promise<void> {
    const generation = connection.modernGeneration;
    if (!generation) return;
    connection.stopListening?.();
    delete connection.stopListening;
    const invalidate = (method: string) => {
      if (
        method === "notifications/tools/list_changed" &&
        connection.catalogue instanceof ModernToolCatalogue
      )
        connection.catalogue.invalidate();
      if (method === "notifications/prompts/list_changed")
        connection.contextCatalogue?.invalidate("prompts");
      if (
        method === "notifications/resources/list_changed" ||
        method === "notifications/resources/updated"
      )
        connection.contextCatalogue?.invalidate("resources");
    };
    const policy = this.#input.notifications?.() ?? { enabled: true, debounceMs: 0 };
    // Off: the server is never asked to send them, so a changed list is only seen on an explicit refresh.
    if (!policy.enabled) return;
    const batch = batchNotifications(policy.debounceMs, (methods) => methods.forEach(invalidate));
    const stop = await listenModernMcp({
      generation,
      resources,
      signal: connection.controller.signal,
      current: () => this.#live(connection) && connection.modernGeneration === generation,
      notification: (method) => batch.push(method),
      unavailable: () => {
        batch.cancel();
        invalidate("notifications/tools/list_changed");
        invalidate("notifications/prompts/list_changed");
        invalidate("notifications/resources/list_changed");
      },
    });
    connection.stopListening = () => {
      batch.cancel();
      stop();
    };
  }

  async refreshTools(profileId: string, serverId: string): Promise<void> {
    const connection = this.#connections.get(key(profileId, serverId));
    if (!connection || connection.status !== "connected" || !this.#current(connection))
      throw new Error("MCP server is not connected or current");
    const catalogue = connection.catalogue;
    if (!catalogue) throw new Error("MCP catalogue is unavailable");
    if (connection.contextPending) throw new Error("MCP context discovery or invocation is busy");
    if (catalogue instanceof ModernToolCatalogue) {
      if (catalogue.isBusy || connection.refreshing)
        throw new Error("MCP discovery or invocation is busy");
      connection.refreshing = true;
      try {
        await this.#loadModern(connection);
      } catch (error) {
        delete connection.modernGeneration;
        throw error;
      } finally {
        connection.refreshing = false;
      }
    } else await catalogue.refresh();
    if (!this.#current(connection)) throw new Error("MCP configuration changed during discovery");
  }

  #contextCatalogue(
    connection: Connection,
  ): CurrentMcpCatalogue<"tools"> | ModernContextCatalogue | undefined {
    return connection.catalogue instanceof CurrentMcpCatalogue
      ? connection.catalogue
      : connection.contextCatalogue;
  }

  #connected(profileId: string, serverId: string): Connection {
    const connection = this.#connections.get(key(profileId, serverId));
    if (!connection || connection.status !== "connected" || !this.#current(connection))
      throw new Error("MCP server is not connected or current");
    this.#touch(connection);
    return connection;
  }

  #contextCurrent(
    connection: Connection,
    snapshot: ContextSnapshot,
    entry: CachedContextEntry,
  ): boolean {
    const catalogue = this.#contextCatalogue(connection);
    return (
      connection.status === "connected" &&
      !connection.refreshing &&
      this.#current(connection) &&
      connection.contexts === snapshot &&
      catalogue?.contextEntries(entry.raw.provenance.family) ===
        snapshot.sources[entry.raw.provenance.family]
    );
  }

  async pageContexts(
    profileId: string,
    serverId: string,
    cursor?: string,
  ): Promise<McpContextPage> {
    const connection = this.#connected(profileId, serverId);
    const catalogue = this.#contextCatalogue(connection);
    if (!catalogue) throw new Error("MCP context catalogue is unavailable");
    let offset = 0;
    if (cursor === undefined) {
      if (
        connection.contextPending ||
        connection.refreshing ||
        connection.catalogue?.isBusy ||
        catalogue.isBusy
      )
        throw new Error("MCP discovery or invocation is busy");
      connection.contextPending = true;
      delete connection.contexts;
      try {
        const rawEntries: CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[] = [];
        const sources: ContextSnapshot["sources"] = {};
        for (const family of CONTEXT_FAMILIES) {
          if (catalogue.supportsFamily(family)) {
            const entries = await catalogue.refreshContext(family);
            sources[family] = entries;
            rawEntries.push(...entries);
          }
        }
        if (connection.modernGeneration) {
          await this.#listenModern(
            connection,
            rawEntries.flatMap((entry) =>
              entry.provenance.family === "resources" ? [entry.provenance.uri] : [],
            ),
          );
        }
        if (!this.#current(connection))
          throw new Error("MCP configuration changed during context discovery");
        const binding = digest([connection.identity, randomUUID()]);
        const entries = rawEntries.map((raw): CachedContextEntry => {
          const family = raw.provenance.family;
          const target = family === "resources" ? raw.provenance.uri : raw.provenance.name;
          const view: McpContextEntry = Object.freeze({
            reference: digest([binding, family, target]),
            family,
            target,
            descriptor: raw.descriptor,
            provenance: Object.freeze({
              serverIdentity: connection.identity,
              protocolVersion: connection.protocolVersion,
              declarationBinding: mcpContextDeclarationBinding(
                raw.descriptor,
                connection.protocolVersion,
              ),
              generation: `${raw.provenance.generation}:${raw.provenance.catalogueRevision ?? 0}`,
            }),
          });
          return { raw, view, bytes: Buffer.byteLength(JSON.stringify(view), "utf8") };
        });
        connection.contexts = { binding, sources, entries: Object.freeze(entries) };
      } finally {
        connection.contextPending = false;
      }
    } else {
      const matched = /^([a-f0-9]{64}):([0-9]{1,4})$/u.exec(cursor);
      if (!matched || matched[1] !== connection.contexts?.binding)
        throw new Error("MCP context page cursor is stale");
      offset = Number(matched[2]);
    }
    const snapshot = connection.contexts;
    if (
      !snapshot ||
      offset > snapshot.entries.length ||
      !this.#current(connection) ||
      catalogue.contextEntries("resources") !== snapshot.sources.resources ||
      catalogue.contextEntries("prompts") !== snapshot.sources.prompts
    )
      throw new Error("MCP context metadata changed; refresh before selecting");
    const entries: McpContextEntry[] = [];
    let bytes = 2048;
    let index = offset;
    while (index < snapshot.entries.length && entries.length < 32) {
      const entry = snapshot.entries[index];
      if (!entry) break;
      if (bytes + entry.bytes > MAX_CONTROL_FRAME_BYTES - 2048) break;
      entries.push(entry.view);
      bytes += entry.bytes;
      index++;
    }
    if (!entries.length && index < snapshot.entries.length)
      throw new RangeError("MCP context declaration exceeds private preview bounds");
    return {
      profileId,
      serverId,
      binding: snapshot.binding,
      entries: Object.freeze(entries),
      ...(index < snapshot.entries.length ? { nextCursor: `${snapshot.binding}:${index}` } : {}),
    };
  }

  async selectPromptCommand(
    profileId: string,
    serverId: string,
    command: string,
  ): Promise<SelectedMcpContext> {
    const configured = () => {
      const setting = this.#input.settings(profileId).servers[serverId];
      return setting?.source === "profile" && setting.definition.enabled
        ? setting.definition.promptCommands?.[command]
        : undefined;
    };
    const prompt = configured();
    if (!prompt) throw new Error("MCP prompt command is not mapped in this profile");
    let page = await this.pageContexts(profileId, serverId);
    for (;;) {
      const entry = page.entries.find(
        (candidate) => candidate.family === "prompts" && candidate.target === prompt,
      );
      if (entry) {
        const selected = this.selectContext(profileId, serverId, entry.reference);
        return {
          ...selected,
          current: () => configured() === prompt && selected.current(),
          invoke: (input) =>
            selected.invoke({
              ...input,
              authorizeInvocation: () => configured() === prompt && input.authorizeInvocation(),
            }),
        };
      }
      if (!page.nextCursor) throw new Error("Mapped MCP prompt is not advertised");
      page = await this.pageContexts(profileId, serverId, page.nextCursor);
    }
  }

  selectContext(profileId: string, serverId: string, reference: string): SelectedMcpContext {
    const connection = this.#connected(profileId, serverId);
    const catalogue = this.#contextCatalogue(connection);
    const snapshot = connection.contexts;
    const entry = snapshot?.entries.find((candidate) => candidate.view.reference === reference);
    if (!catalogue || !snapshot || !entry || !this.#contextCurrent(connection, snapshot, entry))
      throw new Error("Selected MCP context declaration is stale; no request was replayed");
    const current = () => this.#contextCurrent(connection, snapshot, entry);
    return {
      serverId,
      entry: entry.view,
      signal: connection.controller.signal,
      current,
      invoke: async (input) => {
        if (
          !current() ||
          connection.contextPending ||
          connection.refreshing ||
          connection.catalogue?.isBusy ||
          catalogue.isBusy
        )
          return { status: "denied" };
        connection.contextPending = true;
        try {
          return await catalogue.invokeContext({
            entry: entry.raw,
            arguments: input.arguments,
            authorizeInvocation: () => current() && input.authorizeInvocation(),
            ...(input.signal === undefined ? {} : { signal: input.signal }),
          });
        } finally {
          connection.contextPending = false;
        }
      },
    };
  }

  /** Tells every connected server that was given the workspace folders that they changed. */
  rootsChanged(): void {
    for (const item of this.#connections.values()) {
      if (
        item.status === "connected" &&
        item.client?.sharesRoots() &&
        item.catalogue instanceof CurrentMcpCatalogue &&
        this.#current(item)
      )
        item.catalogue.notify("notifications/roots/list_changed");
    }
  }

  /** The cleaned usage notes of the profile's connected, current servers; empty when none sent any. */
  instructions(profileId: string): string {
    return composeMcpInstructions(
      [...this.#sentInstructions(profileId)]
        .map(([serverId, text]) => ({ serverId, text }))
        .toSorted((a, b) => a.serverId.localeCompare(b.serverId)),
    );
  }

  #sentInstructions(profileId: string): Map<string, string> {
    const servers = new Map<string, string>();
    for (const item of this.#connections.values()) {
      if (item.profileId !== profileId || item.status !== "connected" || !this.#current(item))
        continue;
      const sent =
        item.catalogue instanceof CurrentMcpCatalogue
          ? item.catalogue.instructions
          : item.modernGeneration?.instructions;
      const text = cleanMcpInstructions(sent);
      if (text !== undefined) servers.set(item.serverId, text);
    }
    return servers;
  }

  /**
   * Names the servers whose instructions changed or were withdrawn since the last request of the
   * profile; empty when none did, so an unchanged prompt gains nothing. Reading it counts as telling.
   */
  instructionsNotice(profileId: string): string {
    const current = this.#sentInstructions(profileId);
    const before = this.#announced.get(profileId);
    const next = new Map(current);
    // A server stopped for being idle has not withdrawn anything.
    for (const [serverId, text] of before ?? [])
      if (!next.has(serverId) && this.#parked.has(key(profileId, serverId)))
        next.set(serverId, text);
    this.#announced.set(profileId, next);
    if (!before) return "";
    return composeMcpInstructionsNotice(
      [...current].filter(([serverId, text]) => before.get(serverId) !== text).map(([id]) => id),
      [...before.keys()].filter((serverId) => !next.has(serverId)),
    );
  }

  references(profileId: string): Readonly<Record<string, string>> {
    const references: Record<string, string> = Object.create(null);
    for (const item of this.#connections.values()) {
      if (item.profileId !== profileId || item.status !== "connected" || !this.#current(item))
        continue;
      const entries = item.catalogue?.entries;
      if (entries === undefined) continue;
      references[`mcp:${item.serverId}`] =
        `${item.identity}:${digest(entries.map((entry) => [entry.descriptor, entry.provenance.generation, entry.provenance.catalogueRevision]))}`;
    }
    return Object.freeze(references);
  }

  select(
    execution: ManagedFileExecution,
    references: Readonly<Record<string, string>>,
  ): readonly SelectedMcpTool[] {
    const groups = Object.entries(references)
      .filter(([name]) => name.startsWith("mcp:"))
      .flatMap(([name, binding]) => {
        const serverId = name.slice(4);
        const connection = this.#connections.get(key(execution.profileId, serverId));
        const catalogue = connection?.catalogue;
        const entries = catalogue?.entries;
        if (
          !connection ||
          !catalogue ||
          !entries ||
          !this.#current(connection) ||
          `${connection.identity}:${digest(entries.map((entry) => [entry.descriptor, entry.provenance.generation, entry.provenance.catalogueRevision]))}` !==
            binding
        )
          throw new Error(
            "Admitted MCP binding is unavailable; no connection or effect was replayed",
          );
        const setting = this.#input.settings(execution.profileId).servers[serverId]?.definition;
        if (!setting) throw new Error("MCP server settings unavailable");
        const visible = new Set(
          filterMcpTools(
            entries.map((entry) => entry.provenance.name),
            setting.tools,
          ),
        );
        this.#touch(connection);
        const authorize = (
          input: Parameters<NonNullable<SelectedMcpTool["authorizeInvocation"]>>[0],
        ) => {
          this.#touch(connection);
          return (
            input.execution.profileId === connection.profileId &&
            !connection.refreshing &&
            !connection.contextPending &&
            this.#current(connection) &&
            connection.catalogue === catalogue &&
            catalogue.entries?.includes(input.entry) === true
          );
        };
        const members = entries
          .filter((entry) => visible.has(entry.provenance.name))
          .map((entry) => ({
            alias: `mcp_${`${serverId}_${entry.provenance.name}`.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 19)}_${digest([serverId, entry.provenance.name]).slice(0, 40)}`,
            entry,
            catalogue,
            execution,
            ...(connection.env ? { envEcho: { server: serverId, env: connection.env } } : {}),
            authorizeInvocation: authorize,
          }));
        const discovered = setting.discovery !== undefined && setting.discovery.strategy !== "all";
        const threshold = discovered ? 0 : (this.#input.foldThreshold?.() ?? 0);
        const tools = foldLargeMcpServer({ serverId, members, threshold, authorize });
        return [{ tools, setting, current: () => this.#current(connection) }];
      });
    return configureMcpDiscovery(groups);
  }

  async disconnect(profileId: string, serverId: string, force = false): Promise<void> {
    const id = key(profileId, serverId);
    this.#parked.delete(id);
    const connection = this.#connections.get(id);
    if (!connection) return;
    const registry = connection.shared;
    if (registry) {
      this.#connections.delete(id);
      if (registry.release(connection, this) > 0) return;
      const minutes = this.#input.idleStopMinutes?.() ?? 0;
      if (!force && connection.status === "connected" && minutes > 0) {
        this.#touch(connection);
        return this.#armIdle(connection);
      }
    }
    await this.#teardown(connection);
  }

  async #teardown(connection: Connection): Promise<void> {
    connection.shared?.drop(connection);
    clearTimeout(connection.idleTimer);
    const pending = connection.pending;
    connection.status = "disconnected";
    connection.controller.abort(new Error("User disconnected MCP server"));
    connection.stopListening?.();
    delete connection.stopListening;
    if (connection.catalogue instanceof CurrentMcpCatalogue) connection.catalogue.disable();
    // A canceled acquisition can still be unwinding an approval/journal operation.
    if (pending) await pending.catch(() => {});
    await connection.cleanup;
  }

  async reconcile(): Promise<void> {
    await Promise.all(
      [...this.#connections.values()]
        .filter((item) => !this.#current(item))
        .map((item) => this.disconnect(item.profileId, item.serverId)),
    );
  }

  async close(): Promise<void> {
    await Promise.all(
      [...this.#connections.values()].map((item) =>
        this.disconnect(item.profileId, item.serverId, true),
      ),
    );
  }
}
