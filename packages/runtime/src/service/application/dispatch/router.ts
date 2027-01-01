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
import { hiddenFrom } from "../private-work.ts";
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

const USER_ONLY = new Set([
  "client.account.resets",
  "client.account.spendReset",
  "client.runtime.quitState",
  "client.runtime.quitChoice.set",
  "client.runtime.quit",
  "client.runtime.retire",
  "client.worktrees.leftovers",
  "client.worktrees.settle",
  "client.runtime.open",
  "client.command.grant.migrate",
  "client.command.invoke",
  "client.contributions.snapshot",
  "client.session.subscribe",
  "client.session.unsubscribe",
  "client.view.action",
  "client.plugins.list",
  "client.plugins.resources",
  "client.plugins.remove",
  "client.plugins.update.settle",
  "client.plugins.review",
  "client.plugins.approve",
  "client.plugins.enabled.set",
  "client.plugins.restart",
  "client.plugins.permission",
  "client.network.destinations.list",
  "client.network.destinations.set",
  "client.network.destinations.remove",
  "client.network.credential.set",
  "client.network.credential.status",
  "client.network.credential.clear",
  "client.plugin.secret.set",
  "client.plugin.secret.status",
  "client.plugin.secret.clear",
  "client.acp.mcp.attach",
  "client.acp.mcp.detach",
  "client.mcp.connection.list",
  "client.mcp.connection.connect",
  "client.mcp.connection.disconnect",
  "client.mcp.connection.refresh",
  "client.mcp.settings.get",
  "client.mcp.settings.set",
  "client.mcp.settings.clear",
  "client.mcp.credential.set",
  "client.mcp.credential.clear",
  "client.mcp.env.set",
  "client.mcp.env.status",
  "client.mcp.env.clear",
  "client.mcp.header.set",
  "client.mcp.header.status",
  "client.mcp.header.clear",
  "client.mcp.projectFile.list",
  "client.mcp.projectFile.approve",
  "client.mcp.credential.status",
  "client.mcp.oauth.begin",
  "client.mcp.oauth.complete",
  "client.mcp.oauth.status",
  "client.mcp.oauth.cancel",
  "client.mcp.oauth.signout",
  "client.skills.settings.get",
  "client.skills.settings.set",
  "client.skills.settings.clear",
  "client.profile.list",
  "client.profile.providerBindings.list",
  "client.provider.models.list",
  "client.provider.auth",
  "client.profile.open",
  "client.profile.authReferences.select",
  "client.profile.name.set",
  "client.profile.theme.set",
  "client.profile.appearance.settings.set",
  "client.profile.context.settings.set",
  "client.context.state.get",
  "client.context.consent.decide",
  "client.context.compact.request",
  "client.context.prune.request",
  "client.side.ask",
  "client.side.cancel",
  "client.handoff.summarize",
  "client.ask.answer",
  "client.ask.hold",
  "client.hosttools.set",
  "client.hosttools.result",
  "client.hosttools.update",
  "client.job.cancel",
  "client.jobs.state",
  "client.job.output",
  "client.address.read",
  "client.address.kinds",
  "client.profile.authReferences.follow",
  "client.profile.authReferences.freeze",
  "client.profile.authReferences.detach",
  "client.profile.appearance.follow",
  "client.profile.appearance.freeze",
  "client.profile.appearance.detach",
  "client.profile.pluginConfiguration.follow",
  "client.profile.pluginConfiguration.freeze",
  "client.profile.pluginConfiguration.detach",
  "client.profile.pluginSettings.get",
  "client.profile.pluginSettings.set",
  "client.profile.instructions.preview",
  "client.profile.tools.preview",
  "client.profile.instructions.set",
  "client.profile.instructions.follow",
  "client.profile.instructions.freeze",
  "client.profile.instructions.detach",
  "client.profile.skills.set",
  "client.profile.skills.clear",
  "client.profile.skills.follow",
  "client.profile.skills.freeze",
  "client.profile.skills.detach",
  "client.profile.theme.revert",
  "client.profile.discard",
  "client.profile.save",
  "client.profile.export",
  "client.profile.import.preview",
  "client.profile.import",
  "client.profile.create",
  "client.profile.starter.offer",
  "client.profile.starter.confirm",
  "client.profile.copy",
  "client.profile.delete",
  "client.profile.select",
  "client.session.create",
  "client.session.open",
  "client.session.model.select",
  "client.session.model.default",
  "client.session.submit",
  "client.session.stop",
  "client.session.stopAndContinue",
  "client.subscription.state",
  "client.subscription.resume",
  "client.subscription.cancel",
  "client.child.stop",
  "client.child.revive",
  "client.child.steer",
  "client.session.steer",
  "client.child.entries",
  "client.runtime.policy.set",
  "client.window.policy.set",
  "client.window.private.left",
  "client.window.work",
  "client.window.stop",
  "client.session.shell",
  "client.session.shell.stop",
  "client.queue.snapshot",
  "client.queue.read",
  "client.queue.follow",
  "client.queue.policy.set",
  "client.queue.continue",
  "client.queue.remove",
  "client.queue.resume",
  "client.session.original.get",
  "client.session.original.range.get",
  "client.session.original.pin",
  "client.session.original.lifetime.get",
  "client.originals.settings.get",
  "client.originals.settings.set",
  "client.session.usage.get",
  "client.session.usage.requests.list",
  "client.session.usage.requests.page",
  "client.session.fork",
  "client.session.forks.list",
  "client.session.pack",
  "client.session.unpack",
  "client.workspace.directories",
  "client.session.handoff.link",
  "client.session.catalog.page",
  "client.session.metadata.update",
  "client.session.delete",
  "client.session.context.blocks",
  "client.session.context.drop",
  "client.session.metadata.get",
  "client.session.recorded.page",
  "client.session.recorded.summaries.page",
  "client.session.recorded.preview",
  "client.session.history.page",
  "client.session.recorded.messages.page",
  "client.session.recorded.messages.search",
  "client.session.recorded.turns",
  "client.session.recorded.filtered.page",
  "client.session.recorded.admissions.page",
  "client.session.admission.metadata.get",
  "client.session.contributors.get",
  "client.approval.decide",
  "client.approval.review",
  "client.command.approval.decide",
  "client.command.approval.session",
  "client.approval.note",
  "client.command.approval.mode.set",
  "client.command.grant.revoke",
  "client.file.grant.revoke",
  "client.command.state.get",
]);
/**
 * An approval or consent prompt is answered only by a connection that controls the session.
 * Its offers reply names the call's selectors (a command's argv, a file's path), so it is gated too.
 */
const DECIDES = new Set([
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

/** Answered by id, for a window that is not in the session too. */
const NAMES_ONE_SESSION = new Set([
  "client.context.state.get",
  "client.context.compact.request",
  "client.context.prune.request",
  "client.side.ask",
  "client.handoff.summarize",
  "client.session.pack",
  "client.session.metadata.update",
  "client.session.usage.get",
  "client.session.usage.requests.list",
  "client.session.usage.requests.page",
  "client.session.contributors.get",
  "client.session.metadata.get",
  "client.session.admission.metadata.get",
  "client.session.history.page",
  "client.session.recorded.preview",
  "client.session.recorded.turns",
  "client.session.recorded.messages.page",
  "client.session.recorded.admissions.page",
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
  if (
    (USER_ONLY.has(call.method) ||
      DECIDES.has(call.method) ||
      call.method.startsWith("client.profile.context.") ||
      call.method.startsWith("client.mcp.context.")) &&
    principal !== "user"
  )
    return rpcError(call, -32001, "user principal required");
  if (DECIDES.has(call.method) && !ctx.controllingUsers.has(connectionId))
    return rpcError(
      call,
      -32001,
      ctx.closing
        ? `${call.method} refused: the runtime is closing and this connection is not a controlling window`
        : `${call.method} refused: this connection does not control the session`,
    );
  const rpcRequest: DispatchRequest = {
    frame,
    call,
    principal,
    sendFrame,
    connectionId,
    ...(reentry ? { reentry } : {}),
  };
  if (
    NAMES_ONE_SESSION.has(call.method) &&
    isRecord(call.params) &&
    typeof call.params["sessionId"] === "string" &&
    hiddenFrom(ctx, connectionId, call.params["sessionId"])
  )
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
