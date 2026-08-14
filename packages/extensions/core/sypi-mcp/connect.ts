/**
 * Server resolution and connection lifecycle: which servers the active profile
 * offers, how each one's transport is opened, and how a connection is retired.
 * A server that fails to start, handshake, or list is notified, closed, and
 * skipped, never crashing its siblings; one that dies mid-session is retired
 * the moment its transport closes. The transport is injected (`./client.ts`)
 * so the whole flow tests headless.
 */
import {
  resolveActiveProfileName,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  createHttpTransport,
  describeMcpError,
  McpClient,
  type HttpTransportConfig,
  type McpClientOptions,
  type McpPromptDefinition,
  type McpTransport,
  type SpawnConfig,
} from "./client.ts";

import { stdioSpawnConfig } from "./spawn-env.ts";
import type { McpState } from "./state.ts";
import { getExternalMcpServers } from "@synthryn/sypi-coding-agent/discovery";
import {
  classifyServers,
  type ClassifiedServers,
  type InactiveServer,
  type ServerConfig,
} from "./validate.ts";

/** Injected seams: how to open each transport, and (optionally) the timeout. */
export interface McpDeps {
  spawn: (config: SpawnConfig) => McpTransport;
  /** Open a streamable-http transport; defaults to `createHttpTransport`. */
  spawnHttp?: (config: HttpTransportConfig) => McpTransport;
  timeoutMs?: number;
  startupGateMs?: number;
}

/** All active (spawnable) servers for a profile's `mcp` block, sorted by name. */
export function activeServers(
  mcp: Readonly<Record<string, unknown>> | undefined,
  activeName: string,
): ServerConfig[] {
  return classifyServers(mcp, activeName).active;
}

/**
 * Merge the extension-fed external servers (core discovery registry) under the
 * profile block. PROFILE (SyPi) servers win on name: a name the profile block
 * claims — active, inactive, or malformed — is never overridden. External
 * servers reuse the profile classifier's own validation by being folded into
 * the same raw block shape, so a malformed external entry lands in `inactive`
 * exactly like a malformed profile entry would. The sse transport has no
 * stdio/http route here and classifies inactive.
 */
function mergeExternalServers(
  profileBlock: Readonly<Record<string, unknown>> | undefined,
  profileName: string,
): ClassifiedServers {
  const profileNames = new Set(Object.keys(profileBlock ?? {}));
  const externalBlock: Record<string, unknown> = {};
  for (const server of getExternalMcpServers()) {
    if (profileNames.has(server.name)) continue;
    const transport = server.transport;
    if (transport.type === "stdio") {
      externalBlock[server.name] = {
        command: transport.command,
        args: transport.args,
        env: transport.env,
      };
    } else if (transport.type === "http") {
      externalBlock[server.name] = {
        url: transport.url,
        headers: transport.headers,
        bearerTokenEnvVar: transport.bearerTokenEnvVar,
      };
    } else {
      externalBlock[server.name] = {};
    }
  }
  if (Object.keys(externalBlock).length === 0) {
    return classifyServers(profileBlock, profileName);
  }
  return classifyServers({ ...profileBlock, ...externalBlock }, profileName);
}

/** Resolve MCP servers from the host's active-profile settings projection. */
export function resolveServers(ctx: ExtensionContext): {
  active: ServerConfig[];
  inactive: InactiveServer[];
  profileName: string;
} {
  const profileName = resolveActiveProfileName(ctx.cwd, ctx.isProjectTrusted());
  const profileBlock = ctx.readScopedSettings("mcp");
  return {
    ...mergeExternalServers(profileBlock, profileName),
    profileName,
  };
}

/** Open the transport a classified-active server needs (stdio spawn or http POST). */
function openTransport(deps: McpDeps, server: ServerConfig): McpTransport {
  if (server.transport === "stdio") return deps.spawn(stdioSpawnConfig(server));
  const bearerTokenEnvVar = server.bearerTokenEnvVar;
  return (deps.spawnHttp ?? createHttpTransport)({
    url: server.url,
    ...(server.headers === undefined ? {} : { headers: server.headers }),
    ...(bearerTokenEnvVar === undefined
      ? {}
      : { getToken: () => process.env[bearerTokenEnvVar] }),
  });
}

/**
 * Move a server into `state.failed` and say so. Shared by the connect failure
 * and by a live connection dropping, so both land the server in one place.
 */
function recordFailure(
  ctx: ExtensionContext,
  state: McpState,
  server: ServerConfig,
  message: string,
): void {
  state.failed.push({
    server: server.name,
    error: message,
    transport: server.transport,
    ...(server.transport === "stdio" && server.inheritEnv === true ? { inheritEnv: true } : {}),
  });
  ctx.ui.notify(`mcp: server "${server.name}" unavailable — ${message}`, "warning");
}

/**
 * A connected server dropped its transport mid-session (crashed, exited, was
 * killed). Its tools can never run again, so the connection is retired the
 * moment the SDK reports the close rather than at the next `/mcp` Enter —
 * op:list and the board both read `state` live, so the model stops being shown
 * tools it cannot call and the user gets told without asking.
 */
function retireConnection(ctx: ExtensionContext, state: McpState, server: ServerConfig): void {
  if (!state.connections.some((conn) => conn.server === server.name)) return;
  state.connections = state.connections.filter((conn) => conn.server !== server.name);
  recordFailure(ctx, state, server, "server disconnected");
}

/**
 * Spawn one classified-active server, registering its tools on success or
 * recording it in `state.failed` (with a warning notify) on failure. The one
 * connect path shared by the bulk `connectServers` pass and `reconnectOne`.
 */
async function connectOneServer(
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  server: ServerConfig,
  onPrompts: (server: string, prompts: readonly McpPromptDefinition[]) => void,
): Promise<void> {
  // Bound outside the try so the catch below can close a client whose
  // handshake already succeeded.
  let client: McpClient | undefined;
  try {
    const clientOptions: McpClientOptions = {
      onDisconnect: (): void => retireConnection(ctx, state, server),
      // Non-fatal (the connection survives — see McpClientOptions.onError), but
      // silent otherwise: without this the only trace of a misbehaving server
      // is inside the SDK, never reaching the user.
      onError: (error: Error): void => {
        ctx.ui.notify(
          `mcp: server "${server.name}" transport error — ${describeMcpError(error)}`,
          "warning",
        );
      },
    };
    if (deps.timeoutMs !== undefined) clientOptions.timeoutMs = deps.timeoutMs;
    client = new McpClient(openTransport(deps, server), clientOptions);
    await client.initialize();
    // Every list is gated on the capability the server declared: a server that
    // supports only resources answers `tools/list` with MethodNotFound, and an
    // ungated call would fail the whole connection over a feature it never
    // claimed. What it does support still registers.
    const [tools, prompts, resources, resourceTemplates] = await Promise.all([
      client.supportsTools ? client.listTools() : Promise.resolve([]),
      client.supportsPrompts ? client.listPrompts() : Promise.resolve([]),
      client.supportsResources ? client.listResources() : Promise.resolve([]),
      client.supportsResources ? client.listResourceTemplates() : Promise.resolve([]),
    ]);
    state.connections.push({
      server: server.name,
      tools,
      prompts,
      resources,
      resourceTemplates,
      client,
      transport: server.transport,
      ...(server.transport === "stdio" && server.inheritEnv === true ? { inheritEnv: true } : {}),
    });
    onPrompts(server.name, prompts);
  } catch (error) {
    // The SDK closes itself only when `initialize` is what failed. Anything
    // that throws after it leaves a live transport — and, for stdio, a live
    // child — that nothing else holds a handle to.
    client?.close();
    recordFailure(ctx, state, server, describeMcpError(error));
  } finally {
    state.deferred = state.deferred.filter((name) => name !== server.name);
  }
}

export async function connectServers(
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  ensureTool: () => void,
  onPrompts: (server: string, prompts: readonly McpPromptDefinition[]) => void,
): Promise<void> {
  const resolved = resolveServers(ctx);
  const { active, inactive } = resolved;
  state.profileName = resolved.profileName;
  state.inactive = inactive;
  if (active.length > 0) ensureTool();
  const pending = active.map((server) => connectOneServer(ctx, deps, state, server, onPrompts));
  const finished = Promise.all(pending).then(() => true);
  const gate = new Promise<false>((resolve) =>
    setTimeout(() => resolve(false), deps.startupGateMs ?? 250),
  );
  if (!(await Promise.race([finished, gate]))) {
    state.deferred = active
      .filter(
        (server) =>
          !state.connections.some((connection) => connection.server === server.name) &&
          !state.failed.some((failed) => failed.server === server.name),
      )
      .map((server) => server.name);
  }
}

/**
 * Reconnect exactly one named server (the `/mcp` board's Enter action): close
 * its existing client, drop it from whichever state list it's in, re-classify
 * against the current profile, and re-spawn via `connectOneServer`.
 */
export async function reconnectOne(
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  ensureTool: () => void,
  onPrompts: (server: string, prompts: readonly McpPromptDefinition[]) => void,
  name: string,
): Promise<void> {
  const existing = state.connections.find((conn) => conn.server === name);
  existing?.client.close();
  state.connections = state.connections.filter((conn) => conn.server !== name);
  state.failed = state.failed.filter((server) => server.server !== name);
  state.inactive = state.inactive.filter((server) => server.name !== name);

  const resolved = resolveServers(ctx);
  state.profileName = resolved.profileName;
  const classified = [...resolved.active, ...resolved.inactive].find(
    (server) => server.name === name,
  );
  if (classified === undefined) return;
  if ("reason" in classified) {
    state.inactive.push(classified);
    return;
  }
  ensureTool();
  await connectOneServer(ctx, deps, state, classified, onPrompts);
}
