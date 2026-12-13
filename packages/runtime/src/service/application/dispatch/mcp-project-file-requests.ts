import { MCP_PROJECT_FILE, readMcpProjectFile } from "../../../mcp/project-file.ts";
import {
  resolveEffectiveMcpSettings,
  type McpServerSetting,
  type McpSettingsTarget,
} from "../../../mcp/settings.ts";
import { identifier, objectParams, response, rpcError } from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { ownersOf } from "../folder-owners.ts";
import type { WorkspaceContext } from "../workspace-context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

function read(ctx: RuntimeContext, workspace: WorkspaceContext, profileId: string) {
  const settings = resolveEffectiveMcpSettings(
    ctx.mcpSettingsStore.read(),
    workspace.identity,
    profileId,
  );
  const saved: Record<string, McpServerSetting> = Object.create(null);
  const taken = new Set<string>();
  for (const [id, entry] of Object.entries(settings.servers)) {
    if (entry.source === "project") saved[id] = entry.definition;
    else taken.add(id);
  }
  return readMcpProjectFile(workspace.directory, saved, taken);
}

/** Saves one reviewed candidate as a disabled project server; nothing from the file runs. */
function save(
  ctx: RuntimeContext,
  workspace: WorkspaceContext,
  profileId: string,
  definition: McpServerSetting,
): void {
  const target: McpSettingsTarget = {
    scope: "project",
    workspaceIdentity: workspace.identity,
    profileId,
  };
  const outcome = ctx.mcpSettingsStore.set(
    target,
    ctx.mcpSettingsStore.read().revision,
    definition,
  );
  if (outcome.status === "conflict") throw new Error("the MCP settings changed; try again");
}

/**
 * The workspace's own `.mcp.json`, read only when `mcp.readProjectFile` allows it. `ask` lists its
 * servers and saves one only when the person approves that exact command; `on` also saves servers
 * new to this project (never replacing a saved one) so they only wait to be enabled. A saved server
 * is always disabled and still asks before its command first runs.
 */
export async function handleMcpProjectFileRequest(
  ctx: RuntimeContext,
  { call, connectionId }: DispatchRequest,
): Promise<DispatchResult> {
  if (
    call.method !== "client.mcp.projectFile.list" &&
    call.method !== "client.mcp.projectFile.approve"
  )
    return UNHANDLED;
  const approve = call.method === "client.mcp.projectFile.approve";
  const params = objectParams(call.params, approve ? ["profileId", "id", "digest"] : ["profileId"]);
  if (
    !params ||
    !identifier(params["profileId"]) ||
    (approve && (typeof params["id"] !== "string" || typeof params["digest"] !== "string"))
  )
    return rpcError(call, -32602, "invalid MCP project file parameters");
  const workspace = ctx.workspaceOf(connectionId);
  if (!workspace.identityIsCurrent())
    return rpcError(call, -32004, "runtime workspace identity changed");
  const profileId = params["profileId"];
  if (ctx.profileCatalog.loadProfile(profileId)?.status !== "available")
    return rpcError(call, -32004, "profile is unavailable");
  const mode = ctx.mcpClient.readProjectFile;
  if (mode === "off") {
    if (approve) return rpcError(call, -32004, "reading the project MCP file is off");
    return response(call, { mode, file: MCP_PROJECT_FILE, present: false, candidates: [] });
  }
  try {
    const { mcp } = await ownersOf(ctx, workspace);
    let result = read(ctx, workspace, profileId);
    if (approve) {
      const entry = result.entries.find(
        ({ candidate }) => candidate.id === params["id"] && candidate.digest === params["digest"],
      );
      if (!entry?.definition || entry.candidate.state === "approved")
        return rpcError(
          call,
          -32602,
          "the file no longer lists that exact server; review it again",
        );
      save(ctx, workspace, profileId, entry.definition);
      await mcp.reconcile();
      return response(call, { approved: entry.candidate.id });
    }
    let saved = false;
    if (mode === "on") {
      for (const { candidate, definition } of result.entries)
        if (candidate.state === "pending" && definition) {
          save(ctx, workspace, profileId, definition);
          saved = true;
        }
      if (saved) {
        await mcp.reconcile();
        result = read(ctx, workspace, profileId);
      }
    }
    return response(call, {
      mode,
      file: MCP_PROJECT_FILE,
      present: result.present,
      ...(result.error === undefined ? {} : { error: result.error }),
      candidates: result.entries.map(({ candidate }) => candidate),
    });
  } catch (error) {
    return rpcError(call, -32004, error instanceof Error ? error.message : "project file failed");
  }
}
