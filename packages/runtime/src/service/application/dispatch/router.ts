import { McpHttpConnectionError } from "../../../mcp/http-transport-shared.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcCallEnvelope,
} from "../../../../../protocol/src/rpc-envelope.ts";
import { isRecord } from "../../../../../protocol/src/value-guards.ts";
import type { PrivateLocalPrincipal } from "../../local-service.ts";
import { rpcError } from "../rpc-frames.ts";
import { SavedPluginReconciliationError } from "../plugin-sessions.ts";
import type { RuntimeContext } from "../context.ts";
import { refusedFor } from "../private-work.ts";
import { isRuntimeMethod, type RuntimeMethod } from "../private-rules.ts";
import { type DispatchRequest, UNHANDLED } from "./request.ts";
import { handleContextRequest } from "./context-requests.ts";
import { handleSideRequest } from "./side-requests.ts";
import { handleRunToolRequest } from "./run-tool-requests.ts";
import { handleApprovalRequest } from "./approval-requests.ts";
import { handleRuntimeRequest } from "./runtime-requests.ts";
import { handlePluginRequest } from "./plugin-requests.ts";
import { handleCommandInvokeRequest } from "./command-invoke-requests.ts";
import { handleQueueRequest } from "./queue-requests.ts";
import { handleMcpRequest } from "./mcp-requests.ts";
import { handleAcpMcpRequest } from "./acp-mcp-requests.ts";
import { handleMcpContextRequest } from "./mcp-context-requests.ts";
import { handleMcpProjectFileRequest } from "./mcp-project-file-requests.ts";
import { handleSkillsRequest } from "./skills-requests.ts";
import { handleProviderRequest } from "./provider-requests.ts";
import { handleProfileEditRequest } from "./profile-edit-requests.ts";
import { handleProfileLifecycleRequest } from "./profile-lifecycle-requests.ts";
import { handleGrantRequest } from "./grant-requests.ts";
import { PluginRefusal } from "../../../plugins/refusal.ts";
import { MigratedPluginDataError } from "../../../plugins/state-migration.ts";
import { handleSessionHistoryRequest } from "./session-history-requests.ts";
import { handleSessionModelRequest } from "./session-model-requests.ts";
import { handleSessionCatalogRequest } from "./session-catalog-requests.ts";
import { handleOriginalRequest } from "./original-requests.ts";
import { handleSessionRunRequest } from "./session-run-requests.ts";
import { handleHostToolRequest } from "./host-tool-requests.ts";
import { handleAccountResetRequest } from "./account-reset-requests.ts";
import { guardProfileDraft } from "./profile-draft-guard.ts";

const EARLY_HANDLERS = [
  handleContextRequest,
  handleSideRequest,
  handleRunToolRequest,
  handleApprovalRequest,
];

const HANDLERS = [
  handleHostToolRequest,
  handleRuntimeRequest,
  handlePluginRequest,
  handleCommandInvokeRequest,
  handleQueueRequest,
  handleMcpRequest,
  handleAcpMcpRequest,
  handleMcpContextRequest,
  handleMcpProjectFileRequest,
  handleSkillsRequest,
  handleProviderRequest,
  handleProfileEditRequest,
  handleProfileLifecycleRequest,
  handleSessionModelRequest,
  handleGrantRequest,
  handleSessionHistoryRequest,
  handleSessionCatalogRequest,
  handleOriginalRequest,
  handleSessionRunRequest,
  handleAccountResetRequest,
];

/** Left to their handlers, which answer a plugin's connection too; every other method is the user's. */
const ANY_PRINCIPAL = new Set<RuntimeMethod>([
  "client.profile.grants.list",
  "client.profile.grants.revoke",
  "client.profile.pluginOrder.get",
  "client.profile.pluginOrder.set",
  "client.profile.pluginTools.set",
  "client.profile.unattended.set",
]);
/**
 * An approval or consent prompt is answered only by a connection that controls the session.
 * Its offers reply names the call's selectors (a command's argv, a file's path), so it is gated too.
 */
const DECIDES = new Set<RuntimeMethod>([
  "client.approval.offers.get",
  "client.command.approval.offers.get",
  "client.mcp.approval.offers.get",
  "client.plugin.approval.offers.get",
  "client.approval.decide",
  "client.approval.review",
  "client.command.approval.decide",
  "client.command.approval.session",
  "client.approval.note",
  "client.mcp.approval.decide",
  "client.plugin.approval.decide",
  "client.context.consent.decide",
]);

/** A snapshot reply (the result itself, or its `snapshot`) shows a pending approval's arguments. */
function withoutPendingApproval(reply: Uint8Array): Uint8Array {
  const envelope = parseRpcEnvelope(reply);
  if (envelope.kind !== "response" || !("result" in envelope) || !isRecord(envelope.result))
    return reply;
  const { pendingApproval: _top, snapshot, ...rest } = envelope.result;
  const inner = isRecord(snapshot) ? snapshot : undefined;
  if (!("pendingApproval" in envelope.result) && !(inner && "pendingApproval" in inner))
    return reply;
  const { pendingApproval: _inner, ...stripped } = inner ?? {};
  return encodeRpcResponse(envelope.id, {
    result: inner ? { ...rest, snapshot: stripped } : rest,
  });
}

export async function dispatchCore(
  ctx: RuntimeContext,
  frame: Uint8Array,
  principal: PrivateLocalPrincipal,
  sendFrame: (frame: Uint8Array) => boolean,
  connectionId: string,
  reentry?: true,
): Promise<Uint8Array | undefined> {
  const reply = await route(ctx, frame, principal, sendFrame, connectionId, reentry);
  // A controlling connection's reply is returned as built, unparsed.
  return reply === undefined || ctx.controllingUsers.has(connectionId)
    ? reply
    : withoutPendingApproval(reply);
}

async function route(
  ctx: RuntimeContext,
  frame: Uint8Array,
  principal: PrivateLocalPrincipal,
  sendFrame: (frame: Uint8Array) => boolean,
  connectionId: string,
  reentry?: true,
): Promise<Uint8Array | undefined> {
  let call: Extract<RpcCallEnvelope, { kind: "request" }>;
  try {
    const parsed = parseRpcEnvelope(frame);
    if (parsed.kind !== "request") return undefined;
    call = parsed;
  } catch {
    return undefined;
  }
  if (
    ctx.closing &&
    call.method !== "client.approval.decide" &&
    call.method !== "client.command.approval.decide" &&
    call.method !== "client.command.approval.session" &&
    call.method !== "client.approval.note" &&
    call.method !== "client.context.consent.decide" &&
    call.method !== "client.session.stop"
  )
    return rpcError(call, -32011, "runtime is draining admitted work");
  const { method } = call;
  if (!isRuntimeMethod(method)) return rpcError(call, -32601, "method not found");
  if (!ANY_PRINCIPAL.has(method) && principal !== "user")
    return rpcError(call, -32001, "user principal required");
  if (DECIDES.has(method) && !ctx.controllingUsers.has(connectionId))
    return rpcError(
      call,
      -32001,
      ctx.closing
        ? `${call.method} refused: the runtime is closing and this connection is not a controlling window`
        : `${call.method} refused: this connection does not control the session`,
    );
  const rpcRequest: DispatchRequest = {
    frame,
    call: { ...call, method },
    principal,
    sendFrame,
    connectionId,
    ...(reentry ? { reentry } : {}),
  };
  if (refusedFor(ctx, connectionId, method, call.params))
    return rpcError(call, -32004, "session is unavailable");
  for (const handle of EARLY_HANDLERS) {
    const handled = await handle(ctx, rpcRequest);
    if (handled !== UNHANDLED) return handled;
  }
  try {
    const refused = await guardProfileDraft(ctx, rpcRequest);
    if (refused) return refused;
    for (const handle of HANDLERS) {
      const handled = await handle(ctx, rpcRequest);
      if (handled !== UNHANDLED) return handled;
    }
    return rpcError(call, -32601, "method not found");
  } catch (error) {
    if (error instanceof McpHttpConnectionError) return rpcError(call, -32010, error.message);
    if (error instanceof SavedPluginReconciliationError || error instanceof PluginRefusal)
      return rpcError(call, -32010, error.message);
    // The wrapped cause can name private paths; only the fixed warning leaves the runtime.
    if (error instanceof MigratedPluginDataError)
      return rpcError(call, -32010, new PluginRefusal("migrated").message);
    return rpcError(
      call,
      -32010,
      "private runtime request failed without changing caller authority",
    );
  }
}

export function installDispatchCore(ctx: RuntimeContext): void {
  ctx.dispatchCore = (frame, principal, sendFrame, connectionId, reentry) =>
    dispatchCore(ctx, frame, principal, sendFrame, connectionId, reentry);
}
