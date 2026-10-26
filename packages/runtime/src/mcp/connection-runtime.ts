import { DEFAULT_MCP_PROTOCOL_VERSION, type McpProtocolVersion } from "./current-lifecycle.ts";
import { createHash } from "node:crypto";
import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { OwnedSession } from "../commands/process-runner.ts";
import type { ManagedFileExecution } from "../tools/managed-files.ts";
import type { EffectiveMcpSettings, McpServerSetting } from "./settings.ts";
import { CurrentMcpCatalogue } from "./tool-catalogue.ts";
import {
  createLegacySseTransport,
  createStatelessHttpTransport,
} from "./streamable-http-transport.ts";
import { openMcpStdioTransport } from "./stdio-transport.ts";

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = (profileId: string, serverId: string): string => JSON.stringify([profileId, serverId]);

export interface McpConnectionStatus {
  readonly serverId: string;
  readonly profileId: string;
  readonly status: "connecting" | "connected" | "disconnected" | "unavailable";
  readonly tools: number;
  readonly commandOutcome: "not-applicable" | "not-started" | "running" | "completed" | "unknown";
  readonly protocolVersion: McpProtocolVersion;
}

interface Connection {
  readonly profileId: string;
  readonly serverId: string;
  readonly transportBinding: string;
  readonly protocolVersion: McpProtocolVersion;
  readonly identity: string;
  readonly controller: AbortController;
  readonly catalogue: CurrentMcpCatalogue<"tools">;
  status: McpConnectionStatus["status"];
  commandOutcome: McpConnectionStatus["commandOutcome"];
  cleanup: Promise<void>;
  pending?: Promise<void>;
}

interface McpConnectionRuntimeOptions {
  readonly workspaceIdentity: string;
  readonly settings: (profileId: string) => EffectiveMcpSettings;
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
    readonly settled: Promise<"completed" | "unknown">;
  }>;
}

/** Only the private user Connect action calls connect. Reading/saving settings never does. */
export class McpConnectionRuntime {
  readonly #connections = new Map<string, Connection>();
  readonly #input: McpConnectionRuntimeOptions;
  constructor(input: McpConnectionRuntimeOptions) {
    this.#input = input;
  }

  #current(connection: Connection): boolean {
    if (connection.controller.signal.aborted) return false;
    try {
      const current = this.#input.settings(connection.profileId).servers[connection.serverId]
        ?.definition;
      return (
        current?.enabled === true &&
        JSON.stringify(current.transport) === connection.transportBinding
      );
    } catch {
      return false;
    }
  }

  status(profileId: string): readonly McpConnectionStatus[] {
    return Object.entries(this.#input.settings(profileId).servers).map(
      ([serverId, { definition }]) => {
        const connection = this.#connections.get(key(profileId, serverId));
        const current = connection !== undefined && this.#current(connection);
        return {
          profileId,
          serverId,
          status:
            !connection || !current
              ? "disconnected"
              : connection.status === "connected" && !connection.catalogue.entries
                ? "unavailable"
                : connection.status,
          tools: current ? (connection.catalogue.entries?.length ?? 0) : 0,
          protocolVersion:
            connection?.protocolVersion ??
            definition.transport.protocolVersion ??
            DEFAULT_MCP_PROTOCOL_VERSION,
          commandOutcome:
            connection?.commandOutcome ??
            (definition.transport.kind === "stdio" ? "not-started" : "not-applicable"),
        };
      },
    );
  }

  async connect(profileId: string, serverId: string, requestSignal: AbortSignal): Promise<void> {
    if (requestSignal.aborted) throw new Error("MCP connection requester closed");
    const previous = this.#connections.get(key(profileId, serverId));
    if (
      previous &&
      this.#current(previous) &&
      previous.status === "connected" &&
      previous.catalogue.entries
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
    const connection: Connection = {
      profileId,
      serverId,
      transportBinding: JSON.stringify(definition.transport),
      protocolVersion,
      identity: `sha256:${digest([this.#input.workspaceIdentity, profileId, serverId, definition.transport])}`,
      controller: new AbortController(),
      catalogue: new CurrentMcpCatalogue("tools"),
      status: "connecting",
      commandOutcome: definition.transport.kind === "stdio" ? "not-started" : "not-applicable",
      cleanup: Promise.resolve(),
    };
    this.#connections.set(key(profileId, serverId), connection);
    const current = () => this.#current(connection);
    const cancelRequest = () => {
      if (connection.status === "connecting")
        connection.controller.abort(new Error("MCP connection requester closed"));
    };
    requestSignal.addEventListener("abort", cancelRequest, { once: true });
    if (requestSignal.aborted) cancelRequest();
    const pending = (async () => {
      try {
        await connection.catalogue.enable({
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
          createTransport: async (signal) => {
            if (definition.transport.kind === "remote") {
              const options:
                | Parameters<typeof createLegacySseTransport>[0]
                | Parameters<typeof createStatelessHttpTransport>[0] = {
                protocolVersion,
                endpoint: definition.transport.url,
                fetch: (url, init) => fetch(url, init),
                signal,
                isCurrentAuthority: current,
                limits: {
                  maxResponseBytes: 4 * 1024 * 1024,
                  maxSseEventBytes: 4 * 1024 * 1024,
                  maxSseLineBytes: 1024 * 1024,
                  maxQueuedFrames: 256,
                  maxQueuedBytes: 8 * 1024 * 1024,
                  maxReceivedFrames: 16384,
                  maxReceivedBytes: 64 * 1024 * 1024,
                  maxActiveRequests: 16,
                  maxLifetimeMs: 30 * 60_000,
                },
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
        if (!current()) throw new Error("MCP configuration changed during connection");
        connection.status = "connected";
      } catch (error) {
        connection.status = "unavailable";
        connection.catalogue.disable();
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
  }

  async refreshTools(profileId: string, serverId: string): Promise<void> {
    const connection = this.#connections.get(key(profileId, serverId));
    if (!connection || connection.status !== "connected" || !this.#current(connection))
      throw new Error("MCP server is not connected or current");
    // The catalogue refuses a busy invocation without changing that invocation's metadata.
    await connection.catalogue.refresh();
    if (!this.#current(connection)) throw new Error("MCP configuration changed during discovery");
  }

  references(profileId: string): Readonly<Record<string, string>> {
    const references: Record<string, string> = Object.create(null);
    for (const item of this.#connections.values()) {
      if (item.profileId !== profileId || item.status !== "connected") continue;
      const entries = item.catalogue.entries;
      if (entries === undefined) continue;
      references[`mcp:${item.serverId}`] =
        `${item.identity}:${digest(entries.map((entry) => entry.descriptor))}`;
    }
    return Object.freeze(references);
  }

  select(
    execution: ManagedFileExecution,
    references: Readonly<Record<string, string>>,
  ): readonly SelectedMcpTool[] {
    return Object.entries(references)
      .filter(([name]) => name.startsWith("mcp:"))
      .flatMap(([name, binding]) => {
        const serverId = name.slice(4);
        const connection = this.#connections.get(key(execution.profileId, serverId));
        if (
          !connection ||
          !this.#current(connection) ||
          !connection.catalogue.entries ||
          `${connection.identity}:${digest(connection.catalogue.entries.map((entry) => entry.descriptor))}` !==
            binding
        )
          throw new Error(
            "Admitted MCP binding is unavailable; no connection or effect was replayed",
          );
        return connection.catalogue.entries.map((entry) => ({
          alias: `mcp_${`${serverId}_${entry.provenance.name}`.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 19)}_${digest([serverId, entry.provenance.name]).slice(0, 40)}`,
          entry,
          catalogue: connection.catalogue,
          execution,
          authorizeInvocation: (
            input: Parameters<NonNullable<SelectedMcpTool["authorizeInvocation"]>>[0],
          ) =>
            input.execution.profileId === connection.profileId &&
            this.#current(connection) &&
            connection.catalogue.entries?.includes(input.entry) === true,
        }));
      });
  }

  async disconnect(profileId: string, serverId: string): Promise<void> {
    const connection = this.#connections.get(key(profileId, serverId));
    if (!connection) return;
    const pending = connection.pending;
    connection.status = "disconnected";
    connection.controller.abort(new Error("User disconnected MCP server"));
    connection.catalogue.disable();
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
      [...this.#connections.values()].map((item) => this.disconnect(item.profileId, item.serverId)),
    );
  }
}
