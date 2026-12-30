import type { GrantDecision } from "../../../runtime/src/service/grants.ts";
import type { McpContextApproval } from "../../../runtime/src/mcp/context-consent.ts";
import { FOLDER_REFUSED } from "../../../protocol/src/private-stream.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import {
  type McpApproval,
  type DisplayedGrantChoice,
  parseApprovalOffers,
  parseGrantDecision,
} from "./approval-wire.ts";
import { StaleProfileReply } from "./peer-state.ts";
import { wireParams, PrivateRuntimeRpcError, text } from "./wire.ts";
import { editorState } from "./profile-views.ts";
import type { PeerContext } from "./peer-context.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

// A method may be listed only if its runtime handler is a pure read or an idempotent draft open:
// profile.open, like the plugin order and settings reads, returns the existing draft or creates one
// equal to the saved profile, so it changes no reply's meaning. Unlisted methods supersede.
const PROFILE_READS: ReadonlySet<string> = new Set([
  "client.profile.open",
  "client.profile.export",
  "client.profile.pluginOrder.get",
  "client.profile.pluginSettings.get",
  "client.profile.instructions.preview",
  "client.profile.tools.preview",
  "client.profile.grants.list",
]);

/** What held when a call was sent: its reply is judged against this. */
interface IssuedCall {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sequence: number;
  readonly workspaceRequest: boolean;
  readonly savedCut: number;
  readonly savedOrder: number;
  readonly profileId: string | undefined;
  readonly epoch: number;
  readonly profileEpoch: number | undefined;
  readonly profileFence: number | undefined;
  readonly cut: ReadonlyMap<string, number>;
  readonly epochCut: ReadonlyMap<string, number>;
}

function superseded(ctx: PeerContext, call: IssuedCall): boolean {
  const { profileId } = call;
  return (
    call.epoch !== ctx.peerEpoch ||
    (call.workspaceRequest && ctx.workspaceIssued !== call.sequence) ||
    (profileId !== undefined &&
      (ctx.issued.get(profileId) !== call.profileFence ||
        (ctx.epochs.get(profileId) ?? 0) !== call.profileEpoch))
  );
}

/** A later change to this profile since the call was sent. */
function profileMoved(ctx: PeerContext, call: IssuedCall, profileId: string): boolean {
  return (
    ctx.issued.get(profileId) !== call.cut.get(profileId) ||
    (ctx.epochs.get(profileId) ?? 0) !== (call.epochCut.get(profileId) ?? 0)
  );
}

function assertReplyId(call: IssuedCall, matches: boolean): void {
  const { method } = call;
  if (
    (method === "client.session.recorded.preview" ||
      method === "client.session.history.page" ||
      method === "client.session.recorded.messages.page" ||
      method === "client.session.recorded.messages.search" ||
      method === "client.session.recorded.turns" ||
      method === "client.session.recorded.filtered.page" ||
      method === "client.session.recorded.admissions.page" ||
      method === "client.session.usage.requests.page") &&
    !matches
  )
    throw new Error("private runtime returned a mismatched recorded reply response");
  if (
    (method.startsWith("client.skills.settings.") || method.startsWith("client.profile.skills.")) &&
    !matches
  )
    throw new Error("private runtime returned a mismatched Skill response");
  if ((call.workspaceRequest || method.startsWith("client.profile.")) && !matches)
    throw new Error("private runtime returned a mismatched profile response");
}

interface WorkspaceReply {
  readonly value: Record<string, unknown>;
  readonly profileId: string;
}

function workspaceReply(
  ctx: PeerContext,
  call: IssuedCall,
  result: Record<string, unknown>,
): WorkspaceReply {
  const { method, params } = call;
  const value = method === "client.profile.delete" ? result["snapshot"] : result;
  if (!isRecord(value) || !isRecord(value["profile"]) || !text(value["profile"]["id"]))
    throw new Error("private runtime returned an invalid workspace profile");
  const profileId = value["profile"]["id"];
  if (profileMoved(ctx, call, profileId)) throw new StaleProfileReply();
  if (
    (method === "client.profile.select" || method === "client.session.create") &&
    profileId !== params["profileId"]
  )
    throw new Error("private runtime returned a mismatched selected profile");
  if (
    method === "client.session.open" &&
    (!isRecord(value["session"]) || value["session"]["id"] !== params["sessionId"])
  )
    throw new Error("private runtime returned a mismatched selected session");
  return { value, profileId };
}

/** Keeps what a reply says about profiles, and drops what it makes stale. */
function recordProfileReply(
  ctx: PeerContext,
  { method, sequence, profileId, epoch, cut }: IssuedCall,
  result: Record<string, unknown>,
): Record<string, unknown> {
  const view = isRecord(result["view"]) ? result["view"] : result;
  const profile = view["profile"];
  if (
    profileId !== undefined &&
    isRecord(profile) &&
    profile["profileId"] !== undefined &&
    profile["profileId"] !== profileId
  )
    throw new Error("private runtime returned a mismatched profile");
  const summary = view["profiles"] ?? result["profiles"];
  if (Array.isArray(summary)) ctx.summaryCuts.set(summary, { issued: cut, sequence, epoch });
  if (isRecord(result["snapshot"]) && Array.isArray(result["snapshot"]["profiles"]))
    ctx.summaryCuts.set(result["snapshot"]["profiles"], { issued: cut, sequence, epoch });
  const guarded = isRecord(result["result"]) ? result["result"] : undefined;
  if (
    profileId !== undefined &&
    guarded?.["status"] === "unavailable" &&
    guarded["reason"] === "profile-unavailable"
  ) {
    ctx.views.delete(profileId);
    ctx.editorStates.delete(profileId);
  }
  const state = guarded?.["editorState"] ?? view["editorState"];
  if (state !== undefined && state !== null) {
    const checked = editorState(state, profileId);
    ctx.editorStates.set(checked.profileId, checked);
    if (checked.sidebar.status === "invalid") ctx.views.delete(checked.profileId);
  }
  if (
    profileId !== undefined &&
    ((method === "client.profile.delete" && result["deleted"] === true) ||
      (["client.profile.save", "client.profile.discard"].includes(method) &&
        (guarded?.["status"] === "saved" ||
          guarded?.["status"] === "discarded" ||
          result["discarded"] === true)))
  )
    ctx.epochs.set(profileId, (ctx.epochs.get(profileId) ?? 0) + 1);
  if (profileId !== undefined && method === "client.profile.delete" && result["deleted"] === true) {
    ctx.editorStates.delete(profileId);
    ctx.summaryVersions.set(profileId, sequence);
  }
  return view;
}

/** Marks the reply's objects so a later use of them can be refused as stale. */
function fenceReply(
  ctx: PeerContext,
  call: IssuedCall,
  result: Record<string, unknown>,
  view: Record<string, unknown>,
  workspace: WorkspaceReply | undefined,
): void {
  const { profileId, epoch } = call;
  if (profileId !== undefined) {
    const fence = {
      profileId,
      sequence: call.profileFence,
      epoch,
      profileEpoch: ctx.epochs.get(profileId) ?? 0,
    };
    ctx.replyFences.set(result, fence);
    ctx.replyFences.set(view, fence);
    if (isRecord(result["snapshot"])) ctx.replyFences.set(result["snapshot"], fence);
  }
  if (workspace !== undefined) {
    const fence = {
      profileId: workspace.profileId,
      sequence: call.cut.get(workspace.profileId),
      epoch,
      profileEpoch: ctx.epochs.get(workspace.profileId) ?? 0,
      workspaceSequence: call.sequence,
    };
    ctx.replyFences.set(result, fence);
    ctx.replyFences.set(workspace.value, fence);
    ctx.savedCuts.set(workspace.value, { generation: call.savedCut, order: call.savedOrder });
  }
}

export function installRpcCall(ctx: PeerContext): void {
  ctx.decideMcpConsent = decideMcpConsent;
  ctx.call = call;
  ctx.assertReplyFence = assertReplyFence;

  async function decideMcpConsent(
    approval: McpApproval | McpContextApproval,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
  ): Promise<void> {
    if (!["deny", "allow-once", "always-workspace", "always-all"].includes(decision))
      throw new Error("invalid consent decision");
    if (!choice) {
      if (decision !== "deny" && decision !== "allow-once")
        throw new Error("persistent consent requires displayed offers");
      const displayed = parseApprovalOffers(
        await call("client.mcp.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        approval.selector.family,
      );
      choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
    }
    if (
      choice.displayed.approvalId !== approval.approvalId ||
      choice.displayed.profileId !== approval.execution.profileId
    )
      throw new Error("displayed approval changed");
    parseGrantDecision(
      await call("client.mcp.approval.decide", {
        approval,
        decision,
        offerId: choice.offerId,
        revision: choice.displayed.revision,
        expectedEpoch: choice.displayed.epoch,
        highRiskConfirmed: choice.highRiskConfirmed,
      }),
      decision,
      choice,
    );
  }

  async function call(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (ctx.disconnected) throw new StaleProfileReply();
    const requestId = `profile-${++ctx.requestNumber}`;
    const sequence = ctx.requestNumber;
    const workspaceRequest = [
      "client.runtime.open",
      "client.profile.list",
      "client.profile.select",
      "client.session.create",
      "client.session.open",
      "client.profile.delete",
    ].includes(method);
    if (workspaceRequest) ctx.workspaceIssued = sequence;
    const savedOrder = workspaceRequest ? ++ctx.savedReadOrder : ctx.savedReadOrder;
    if (
      [
        "client.profile.save",
        "client.profile.create",
        "client.profile.copy",
        "client.profile.import",
        "client.profile.delete",
      ].includes(method)
    )
      ctx.invalidateSaved();
    const savedCut = ctx.savedGeneration;
    if (method === "client.runtime.open" && ctx.bootstrapOverflow) {
      ctx.bootstrapOverflow = false;
      ctx.deferredSavedNotices.clear();
    }
    // A saved read changes nothing the peer holds, so it must not supersede a call in flight.
    const profileId =
      method.startsWith("client.profile.") &&
      params["saved"] !== true &&
      typeof params["profileId"] === "string"
        ? params["profileId"]
        : undefined;
    const epoch = ctx.peerEpoch;
    const profileEpoch = profileId === undefined ? undefined : (ctx.epochs.get(profileId) ?? 0);
    // A listed read is fenced only by later state-changing calls, so reads never supersede each other.
    if (profileId !== undefined && !PROFILE_READS.has(method)) ctx.issued.set(profileId, sequence);
    const profileFence = profileId === undefined ? undefined : ctx.issued.get(profileId);
    const issued: IssuedCall = {
      method,
      params,
      sequence,
      workspaceRequest,
      savedCut,
      savedOrder,
      profileId,
      epoch,
      profileEpoch,
      profileFence,
      cut: new Map(ctx.issued),
      epochCut: new Map(ctx.epochs),
    };
    const selectedAtIssue = ctx.selectedProfileId;
    const assertCallFence = (): void => {
      if (superseded(ctx, issued)) throw new StaleProfileReply();
      if (
        workspaceRequest &&
        selectedAtIssue !== undefined &&
        profileMoved(ctx, issued, selectedAtIssue)
      )
        throw new StaleProfileReply();
    };
    let transport:
      | { readonly status: "received"; readonly frame: Uint8Array }
      | { readonly status: "transport-unavailable" };
    try {
      transport = {
        status: "received",
        frame: await ctx.connection.sendFrame(
          encodeRpcRequest(method, requestId, wireParams(params)),
        ),
      };
    } catch (error) {
      if (!workspaceRequest) throw error;
      transport = { status: "transport-unavailable" };
    }
    if (transport.status === "transport-unavailable") {
      assertCallFence();
      if (ctx.savedGeneration === savedCut && ctx.savedReadOrder === savedOrder)
        ctx.savedSidebar.clear();
      throw new Error("private runtime workspace unavailable");
    }
    const envelope = parseRpcEnvelope(transport.frame);
    if (envelope.kind !== "response") throw new Error("private runtime omitted an RPC response");
    assertReplyId(issued, envelope.id === requestId);
    if ("error" in envelope) {
      if (workspaceRequest) {
        assertCallFence();
        if (ctx.savedGeneration === savedCut && ctx.savedReadOrder === savedOrder)
          ctx.savedSidebar.clear();
      }
      throw new PrivateRuntimeRpcError(
        workspaceRequest && envelope.error.code !== FOLDER_REFUSED
          ? "private runtime workspace unavailable"
          : envelope.error.message,
        envelope.error.code,
      );
    }
    if (superseded(ctx, issued)) throw new StaleProfileReply();
    if (isRecord(envelope.result)) {
      const result = envelope.result;
      const workspace = workspaceRequest ? workspaceReply(ctx, issued, result) : undefined;
      const view = recordProfileReply(ctx, issued, result);
      fenceReply(ctx, issued, result, view, workspace);
    }
    return envelope.result;
  }

  function assertReplyFence(value: unknown): void {
    if (value === null || typeof value !== "object") return;
    const fence = ctx.replyFences.get(value);
    if (
      fence &&
      (ctx.peerEpoch !== fence.epoch ||
        (fence.workspaceSequence !== undefined &&
          ctx.workspaceIssued !== fence.workspaceSequence) ||
        ctx.issued.get(fence.profileId) !== fence.sequence ||
        (ctx.epochs.get(fence.profileId) ?? 0) !== fence.profileEpoch)
    )
      throw new StaleProfileReply();
  }
}
