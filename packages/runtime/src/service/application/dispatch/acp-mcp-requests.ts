import { createMcpClientHandlers, type McpClientServices } from "../../../mcp/client-handlers.ts";
import { McpConnectionRuntime } from "../../../mcp/connection-runtime.ts";
import { parseAcpMcpServer, type AcpMcpServer } from "../../../mcp/acp-passthrough.ts";
import type { ManagedFileExecution } from "../../../tools/managed-files/types.ts";
import { askDialog } from "../../../tools/dialog.ts";
import { identifier, objectParams, response, rpcError } from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { ownersOf, type FolderOwners } from "../folder-owners.ts";
import { appendEvent } from "../session-state.ts";
import { mcpLauncher } from "../mcp-connections.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

/** Each server is a connection or a child process. */
const MAX_ACP_MCP_SERVERS = 16;
const NOT_ATTACHED = "ACP session is not attached";

/** The folder's configured servers for a run, with the ACP session's own in front of same-named ones. */
export function selectWithAcp(
  ctx: RuntimeContext,
  folder: Pick<FolderOwners, "workspace" | "mcp">,
  admitted: {
    readonly execution: ManagedFileExecution;
    readonly admission: { readonly scope: { readonly identity: { readonly sessionId: string } } };
  },
  references: Readonly<Record<string, string>>,
) {
  const folderId = folder.workspace.identity;
  const { sessionId } = admitted.admission.scope.identity;
  return [
    ...folder.mcp.select(admitted.execution, ctx.acpMcp.visible(folderId, sessionId, references)),
    ...ctx.acpMcp.select(folderId, sessionId, admitted.execution),
  ];
}

export async function handleAcpMcpRequest(
  ctx: RuntimeContext,
  { call, connectionId }: DispatchRequest,
): Promise<DispatchResult> {
  if (call.method !== "client.acp.mcp.attach" && call.method !== "client.acp.mcp.detach")
    return UNHANDLED;
  const attach = call.method === "client.acp.mcp.attach";
  const params = objectParams(
    call.params,
    attach ? ["sessionId", "profileId", "servers", "stdioApproved"] : ["sessionId"],
  );
  const stdio = params?.["stdioApproved"];
  if (
    !params ||
    !identifier(params["sessionId"]) ||
    (attach &&
      (!identifier(params["profileId"]) ||
        !Array.isArray(params["servers"]) ||
        !Array.isArray(stdio) ||
        stdio.some((name) => typeof name !== "string")))
  )
    return rpcError(call, -32602, "invalid ACP MCP parameters");
  const workspace = ctx.workspaceOf(connectionId);
  if (!workspace.identityIsCurrent())
    return rpcError(call, -32004, "runtime workspace identity changed");
  const sessionId = params["sessionId"];
  if (!attach) {
    await ctx.acpMcp.close(workspace.identity, sessionId, connectionId);
    return response(call, {});
  }
  // A session this connection did not create or open answers like one this folder does not have.
  if (!ctx.openedSessions.get(connectionId)?.has(sessionId))
    return rpcError(call, -32004, NOT_ATTACHED);
  const profileId = params["profileId"] as string;
  if (ctx.profileCatalog.loadProfile(profileId)?.status !== "available")
    return rpcError(call, -32004, "profile is unavailable");
  if (ctx.closing) return rpcError(call, -32004, "runtime is closing");
  const listed = params["servers"] as unknown[];
  if (listed.length > MAX_ACP_MCP_SERVERS)
    return rpcError(
      call,
      -32602,
      `an attach takes at most ${MAX_ACP_MCP_SERVERS} servers, got ${listed.length}`,
    );
  // `stdioApproved` and `acp.mcpPassthrough` are the client's to enforce (SyPi's ACP server does);
  // here a stdio server is parsed only when named there. Its command still goes through the
  // folder's command policy, where that answer, given about this command line, stands for one
  // approval; a command policy holds for a person is asked about again.
  const approved = new Set(stdio as string[]);
  const failed: { name: string; error: string }[] = [];
  const servers: AcpMcpServer[] = [];
  const launches = new Map<string, string>(); // stdio server name -> the entry that was approved
  for (const raw of listed) {
    const name = (raw as { name?: unknown } | null)?.name;
    try {
      const server = parseAcpMcpServer(raw, typeof name === "string" && approved.has(name));
      servers.push(server);
      if (server.setting.transport.kind === "stdio")
        launches.set(server.setting.id, JSON.stringify(raw));
    } catch (error) {
      failed.push({
        name: typeof name === "string" ? name : "?",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // Registered before the first await: a connection that closes while the folder's owners are
  // built still aborts this attach.
  const controller = new AbortController();
  ctx.mcpConnectionRequests.set(
    connectionId,
    (ctx.mcpConnectionRequests.get(connectionId) ?? new Set()).add(controller),
  );
  try {
    const folder = await ownersOf(ctx, workspace);
    if (controller.signal.aborted) return rpcError(call, -32004, "the connection closed");
    const services: McpClientServices = {
      policy: () => ctx.mcpClient,
      folders: async () => [workspace.directory, ...(await folder.addedRoots())],
      dialog: (serverId, spec, signal) => {
        // A question from the session's server appears in that session, as its launch approval does.
        const asked =
          [...ctx.sessions.values()].find((open) => open.identity.sessionId === sessionId) ??
          ctx.seed;
        return askDialog({
          broker: ctx.runTools.asks,
          sink: (event) => appendEvent(asked, event, ctx.fanout),
          identity: asked.identity,
          origin: { id: serverId, origin: "mcp" },
          spec,
          signal,
        });
      },
      rootsConsent: new Map(),
    };
    const opened = await ctx.acpMcp.open({
      folder: workspace.identity,
      sessionId,
      connectionId,
      profileId,
      servers,
      signal: controller.signal,
      build: (hooks) => {
        // The launcher reads a stdio server's environment from the credential store; a session
        // server's values come from the editor and are never stored.
        const scoped = Object.create(ctx, {
          mcpCredentials: { value: { readEnv: (_p: string, server: never) => hooks.env(server) } },
        }) as RuntimeContext;
        return new McpConnectionRuntime({
          budget: () => ctx.mcpBudget,
          client: (id, server) => createMcpClientHandlers(id, server, services),
          workspaceIdentity: hooks.workspaceIdentity,
          credential: hooks.credential,
          settings: hooks.settings,
          launch: mcpLauncher(
            scoped,
            folder,
            () => sessionId,
            (id) => {
              const launch = launches.get(id);
              return (
                launch !== undefined &&
                ctx.acpMcp.takeApproval(workspace.identity, sessionId, launch)
              );
            },
          ),
        });
      },
    });
    if (opened === undefined) return rpcError(call, -32004, NOT_ATTACHED);
    return response(call, { connected: opened.connected, failed: [...failed, ...opened.failed] });
  } finally {
    const owned = ctx.mcpConnectionRequests.get(connectionId);
    owned?.delete(controller);
    if (owned?.size === 0) ctx.mcpConnectionRequests.delete(connectionId);
  }
}
