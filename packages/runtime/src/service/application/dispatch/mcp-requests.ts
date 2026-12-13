import { isCustomMcpHeaderName } from "../../../mcp/header-names.ts";
import {
  parseMcpServerSetting,
  resolveEffectiveMcpSettings,
  type McpSettingsTarget,
} from "../../../mcp/settings.ts";
import {
  objectParamsWithOptional,
  identifier,
  rpcError,
  response,
  objectParams,
} from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { ownersOf } from "../folder-owners.ts";
import { reconcileMcp } from "../mcp-connections.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleMcpRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const {
    profileCatalog,
    mcpConnectionRequests,
    updateIdle,
    mcpSettingsStore,
    mcpOAuth,
    mcpCredentials,
  } = ctx;
  const workspace = ctx.workspaceOf(connectionId);
  const workspaceIdentity = workspace.identity;
  switch (call.method) {
    case "client.mcp.connection.list":
    case "client.mcp.connection.connect":
    case "client.mcp.connection.disconnect":
    case "client.mcp.connection.refresh": {
      const list = call.method === "client.mcp.connection.list";
      const params = objectParamsWithOptional(
        call.params,
        list ? ["profileId"] : ["profileId", "serverId"],
        [],
      );
      if (!params || !identifier(params["profileId"]) || (!list && !identifier(params["serverId"])))
        return rpcError(call, -32602, "invalid MCP connection parameters");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const mcpConnections = (await ownersOf(ctx, workspace)).mcp;
      if (!list) {
        if (call.method === "client.mcp.connection.connect") {
          if (ctx.closing) return rpcError(call, -32004, "runtime is closing");
          const controller = new AbortController();
          let owned = mcpConnectionRequests.get(connectionId);
          if (!owned) {
            owned = new Set();
            mcpConnectionRequests.set(connectionId, owned);
          }
          owned.add(controller);
          updateIdle();
          try {
            const target = resolveEffectiveMcpSettings(
              mcpSettingsStore.read(),
              workspaceIdentity,
              profileId,
            ).servers[params["serverId"] as string]?.definition;
            if (target?.transport.kind === "remote")
              await mcpOAuth.ensureFresh(
                profileId,
                target as typeof target & { transport: { kind: "remote" } },
                controller.signal,
              );
            await mcpConnections.connect(
              profileId,
              params["serverId"] as string,
              controller.signal,
            );
          } finally {
            owned.delete(controller);
            if (owned.size === 0) mcpConnectionRequests.delete(connectionId);
            updateIdle();
          }
        } else if (call.method === "client.mcp.connection.disconnect")
          await mcpConnections.disconnect(profileId, params["serverId"] as string);
        else await mcpConnections.refreshTools(profileId, params["serverId"] as string);
      }
      return response(call, mcpConnections.status(profileId));
    }
    case "client.mcp.credential.set":
    case "client.mcp.credential.status":
    case "client.mcp.credential.clear": {
      const set = call.method === "client.mcp.credential.set";
      const params = objectParams(
        call.params,
        set ? ["profileId", "serverId", "token", "expectedOrigin"] : ["profileId", "serverId"],
      );
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["serverId"]) ||
        (set &&
          (typeof params["token"] !== "string" || typeof params["expectedOrigin"] !== "string"))
      )
        return rpcError(call, -32602, "invalid MCP credential parameters");
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      const server = resolveEffectiveMcpSettings(
        mcpSettingsStore.read(),
        workspaceIdentity,
        profileId,
      ).servers[params["serverId"]]?.definition;
      if (!server || server.transport.kind !== "remote")
        return rpcError(call, -32602, "configured remote MCP server required");
      if (call.method === "client.mcp.credential.status")
        return response(call, { stored: mcpCredentials.hasToken(profileId, server) });
      if (set && params["expectedOrigin"] !== new URL(server.transport.url).origin)
        return rpcError(call, -32004, "MCP server origin changed; refresh before setting a token");
      if (set) mcpCredentials.set(profileId, server, params["token"] as string);
      else if (mcpCredentials.readGrant(profileId, server) !== undefined)
        await mcpOAuth.signOut(
          profileId,
          server as typeof server & { transport: { kind: "remote" } },
          AbortSignal.timeout(15_000),
        );
      else mcpCredentials.clear(profileId, server);
      await reconcileMcp(ctx);
      return response(call, {});
    }
    case "client.mcp.oauth.begin":
    case "client.mcp.oauth.complete":
    case "client.mcp.oauth.status":
    case "client.mcp.oauth.cancel":
    case "client.mcp.oauth.signout": {
      const complete = call.method === "client.mcp.oauth.complete";
      const params = objectParams(
        call.params,
        complete ? ["profileId", "serverId", "pasted"] : ["profileId", "serverId"],
      );
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["serverId"]) ||
        (complete && typeof params["pasted"] !== "string")
      )
        return rpcError(call, -32602, "invalid MCP OAuth parameters");
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      const server = resolveEffectiveMcpSettings(
        mcpSettingsStore.read(),
        workspaceIdentity,
        profileId,
      ).servers[params["serverId"]]?.definition;
      if (!server || server.transport.kind !== "remote")
        return rpcError(call, -32602, "configured remote MCP server required");
      const remote = server as typeof server & { transport: { kind: "remote" } };
      const deadline = AbortSignal.timeout(60_000);
      try {
        switch (call.method) {
          case "client.mcp.oauth.begin":
            return response(call, await mcpOAuth.begin(profileId, remote, deadline));
          case "client.mcp.oauth.complete":
            await mcpOAuth.complete(profileId, remote, params["pasted"] as string);
            await reconcileMcp(ctx);
            return response(call, mcpOAuth.status(profileId, remote));
          case "client.mcp.oauth.cancel":
            mcpOAuth.cancel(profileId, remote.id);
            return response(call, mcpOAuth.status(profileId, remote));
          case "client.mcp.oauth.signout":
            await mcpOAuth.signOut(profileId, remote, deadline);
            await reconcileMcp(ctx);
            return response(call, mcpOAuth.status(profileId, remote));
          default:
            return response(call, mcpOAuth.status(profileId, remote));
        }
      } catch (error) {
        return rpcError(
          call,
          -32004,
          error instanceof Error ? error.message : "MCP sign-in failed",
        );
      }
    }
    case "client.mcp.env.set":
    case "client.mcp.env.status":
    case "client.mcp.env.clear": {
      const set = call.method === "client.mcp.env.set";
      const params = objectParams(
        call.params,
        set ? ["profileId", "serverId", "name", "value"] : ["profileId", "serverId", "name"],
      );
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["serverId"]) ||
        typeof params["name"] !== "string" ||
        !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(params["name"]) ||
        (set && (typeof params["value"] !== "string" || params["value"].length > 8192))
      )
        return rpcError(call, -32602, "invalid MCP env parameters");
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      const server = resolveEffectiveMcpSettings(
        mcpSettingsStore.read(),
        workspaceIdentity,
        profileId,
      ).servers[params["serverId"]]?.definition;
      if (!server || server.transport.kind !== "stdio")
        return rpcError(call, -32602, "configured stdio MCP server required");
      if (call.method === "client.mcp.env.status")
        return response(call, {
          stored: mcpCredentials.hasEnv(profileId, server, params["name"]),
        });
      if (set) {
        if (!server.transport.env?.includes(params["name"]))
          return rpcError(call, -32602, "the server does not declare that variable");
        mcpCredentials.setEnv(profileId, server, params["name"], params["value"] as string);
      } else mcpCredentials.clearEnv(profileId, server, params["name"]);
      await reconcileMcp(ctx);
      return response(call, {});
    }
    case "client.mcp.header.set":
    case "client.mcp.header.status":
    case "client.mcp.header.clear": {
      const set = call.method === "client.mcp.header.set";
      const params = objectParams(
        call.params,
        set ? ["profileId", "serverId", "name", "value"] : ["profileId", "serverId", "name"],
      );
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["serverId"]) ||
        typeof params["name"] !== "string" ||
        !isCustomMcpHeaderName(params["name"]) ||
        (set &&
          (typeof params["value"] !== "string" ||
            !/^[\x20-\x7e]{1,8192}$/u.test(params["value"]) ||
            params["value"].trim() !== params["value"]))
      )
        return rpcError(call, -32602, "invalid MCP header parameters");
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      const server = resolveEffectiveMcpSettings(
        mcpSettingsStore.read(),
        workspaceIdentity,
        profileId,
      ).servers[params["serverId"]]?.definition;
      if (!server || server.transport.kind !== "remote")
        return rpcError(call, -32602, "configured remote MCP server required");
      if (call.method === "client.mcp.header.status")
        return response(call, {
          stored: mcpCredentials.hasHeader(profileId, server, params["name"]),
        });
      if (set) {
        if (!server.transport.headers?.includes(params["name"]))
          return rpcError(call, -32602, "the server does not declare that header");
        mcpCredentials.setHeader(profileId, server, params["name"], params["value"] as string);
      } else mcpCredentials.clearHeaders(profileId, server, params["name"]);
      await reconcileMcp(ctx);
      return response(call, {});
    }
    case "client.mcp.settings.get":
    case "client.mcp.settings.set":
    case "client.mcp.settings.clear": {
      const get = call.method === "client.mcp.settings.get";
      const set = call.method === "client.mcp.settings.set";
      const params = objectParamsWithOptional(
        call.params,
        get
          ? ["profileId"]
          : ["profileId", "scope", "expectedRevision", set ? "server" : "serverId"],
        [],
      );
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid MCP settings parameters");
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      if (get)
        return response(
          call,
          resolveEffectiveMcpSettings(mcpSettingsStore.read(), workspaceIdentity, profileId),
        );
      const scope = params["scope"];
      if (
        (scope !== "global" && scope !== "project" && scope !== "profile") ||
        !Number.isSafeInteger(params["expectedRevision"]) ||
        (!set && !identifier(params["serverId"]))
      )
        return rpcError(call, -32602, "invalid MCP settings mutation");
      const target: McpSettingsTarget = { scope, workspaceIdentity, profileId };
      const revision = params["expectedRevision"] as number;
      const removing = resolveEffectiveMcpSettings(
        mcpSettingsStore.read(),
        workspaceIdentity,
        profileId,
      ).servers[
        (set ? (params["server"] as { id?: string } | null)?.id : params["serverId"]) as string
      ];
      const changed = set
        ? mcpSettingsStore.set(target, revision, params["server"])
        : mcpSettingsStore.clear(target, revision, params["serverId"] as string);
      // A removed server's secret environment values go with it.
      if (removing?.source === scope && changed.status === "updated") {
        if (!set) {
          mcpCredentials.clearEnv(profileId, removing.definition);
          mcpCredentials.clearHeaders(profileId, removing.definition);
        } else {
          // Header values whose names the edit no longer declares are discarded.
          const kept = (parseMcpServerSetting(params["server"]).transport as { headers?: string[] })
            .headers;
          for (const name of removing.definition.transport.kind === "remote"
            ? (removing.definition.transport.headers ?? [])
            : [])
            if (!kept?.includes(name))
              mcpCredentials.clearHeaders(profileId, removing.definition, name);
        }
      }
      await reconcileMcp(ctx);
      return response(call, changed);
    }
    default:
      return UNHANDLED;
  }
}
