/**
 * Server resolution and connection lifecycle: which servers the active profile
 * offers, how each one's transport is opened, and how a connection is retired.
 * A server that fails to start, handshake, or list is notified, closed, and
 * skipped, never crashing its siblings; one that dies mid-session is retired
 * the moment its transport closes. The transport is injected (`./client.ts`)
 * so the whole flow tests headless.
 */
import { resolveActiveProfileName } from "@synthryn/sypi-coding-agent/extension-api";
import { createHttpTransport, describeMcpError, McpClient } from "./client.js";
import { stdioSpawnConfig } from "./spawn-env.js";
import { getExternalMcpServers } from "@synthryn/sypi-coding-agent/discovery";
import { classifyServers } from "./validate.js";
/** All active (spawnable) servers for a profile's `mcp` block, sorted by name. */
export function activeServers(mcp, activeName) {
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
function mergeExternalServers(profileBlock, profileName) {
  const profileNames = new Set(Object.keys(profileBlock ?? {}));
  const externalBlock = {};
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
export function resolveServers(ctx) {
  const profileName = resolveActiveProfileName(ctx.cwd, ctx.isProjectTrusted());
  const profileBlock = ctx.readScopedSettings("mcp");
  return {
    ...mergeExternalServers(profileBlock, profileName),
    profileName,
  };
}
/** Open the transport a classified-active server needs (stdio spawn or http POST). */
function openTransport(deps, server) {
  if (server.transport === "stdio") return deps.spawn(stdioSpawnConfig(server));
  const bearerTokenEnvVar = server.bearerTokenEnvVar;
  return (deps.spawnHttp ?? createHttpTransport)({
    url: server.url,
    ...(server.headers === undefined ? {} : { headers: server.headers }),
    ...(bearerTokenEnvVar === undefined ? {} : { getToken: () => process.env[bearerTokenEnvVar] }),
  });
}
/**
 * Move a server into `state.failed` and say so. Shared by the connect failure
 * and by a live connection dropping, so both land the server in one place.
 */
function recordFailure(ctx, state, server, message) {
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
function retireConnection(ctx, state, server) {
  if (!state.connections.some((conn) => conn.server === server.name)) return;
  state.connections = state.connections.filter((conn) => conn.server !== server.name);
  recordFailure(ctx, state, server, "server disconnected");
}
/**
 * Spawn one classified-active server, registering its tools on success or
 * recording it in `state.failed` (with a warning notify) on failure. The one
 * connect path shared by the bulk `connectServers` pass and `reconnectOne`.
 */
async function connectOneServer(ctx, deps, state, server, onPrompts) {
  // Bound outside the try so the catch below can close a client whose
  // handshake already succeeded.
  let client;
  try {
    const clientOptions = {
      onDisconnect: () => retireConnection(ctx, state, server),
      // Non-fatal (the connection survives — see McpClientOptions.onError), but
      // silent otherwise: without this the only trace of a misbehaving server
      // is inside the SDK, never reaching the user.
      onError: (error) => {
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
export async function connectServers(ctx, deps, state, ensureTool, onPrompts) {
  const resolved = resolveServers(ctx);
  const { active, inactive } = resolved;
  state.profileName = resolved.profileName;
  state.inactive = inactive;
  if (active.length > 0) ensureTool();
  const pending = active.map((server) => connectOneServer(ctx, deps, state, server, onPrompts));
  const finished = Promise.all(pending).then(() => true);
  const gate = new Promise((resolve) =>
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
export async function reconnectOne(ctx, deps, state, ensureTool, onPrompts, name) {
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
