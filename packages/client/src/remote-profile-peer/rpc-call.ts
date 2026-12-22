import type { GrantDecision } from "../../../runtime/src/service/grants.ts";
import type { McpContextApproval } from "../../../runtime/src/mcp/context-consent.ts";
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
    const cut = new Map(ctx.issued);
    const epochCut = new Map(ctx.epochs);
    const selectedAtIssue = ctx.selectedProfileId;
    const assertCallFence = (): void => {
      if (
        epoch !== ctx.peerEpoch ||
        (workspaceRequest && ctx.workspaceIssued !== sequence) ||
        (profileId !== undefined &&
          (ctx.issued.get(profileId) !== profileFence ||
            (ctx.epochs.get(profileId) ?? 0) !== profileEpoch))
      )
        throw new StaleProfileReply();
      if (
        workspaceRequest &&
        selectedAtIssue !== undefined &&
        (ctx.issued.get(selectedAtIssue) !== cut.get(selectedAtIssue) ||
          (ctx.epochs.get(selectedAtIssue) ?? 0) !== (epochCut.get(selectedAtIssue) ?? 0))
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
    if (
      (method === "client.session.recorded.preview" ||
        method === "client.session.history.page" ||
        method === "client.session.recorded.messages.page" ||
        method === "client.session.recorded.messages.search" ||
        method === "client.session.recorded.turns" ||
        method === "client.session.recorded.filtered.page" ||
        method === "client.session.recorded.admissions.page" ||
        method === "client.session.usage.requests.page") &&
      envelope.id !== requestId
    )
      throw new Error("private runtime returned a mismatched recorded reply response");
    if (
      (method.startsWith("client.skills.settings.") ||
        method.startsWith("client.profile.skills.")) &&
      envelope.id !== requestId
    )
      throw new Error("private runtime returned a mismatched Skill response");
    if ((workspaceRequest || method.startsWith("client.profile.")) && envelope.id !== requestId)
      throw new Error("private runtime returned a mismatched profile response");
    if ("error" in envelope) {
      if (workspaceRequest) {
        assertCallFence();
        if (ctx.savedGeneration === savedCut && ctx.savedReadOrder === savedOrder)
          ctx.savedSidebar.clear();
      }
      throw new PrivateRuntimeRpcError(
        workspaceRequest ? "private runtime workspace unavailable" : envelope.error.message,
        envelope.error.code,
      );
    }
    if (
      epoch !== ctx.peerEpoch ||
      (workspaceRequest && ctx.workspaceIssued !== sequence) ||
      (profileId !== undefined &&
        (ctx.issued.get(profileId) !== profileFence ||
          (ctx.epochs.get(profileId) ?? 0) !== profileEpoch))
    )
      throw new StaleProfileReply();
    if (isRecord(envelope.result)) {
      const result = envelope.result;
      const workspaceValue = workspaceRequest
        ? method === "client.profile.delete"
          ? result["snapshot"]
          : result
        : undefined;
      let workspaceProfileId: string | undefined;
      if (workspaceRequest) {
        if (
          !isRecord(workspaceValue) ||
          !isRecord(workspaceValue["profile"]) ||
          !text(workspaceValue["profile"]["id"])
        )
          throw new Error("private runtime returned an invalid workspace profile");
        workspaceProfileId = workspaceValue["profile"]["id"];
        if (
          ctx.issued.get(workspaceProfileId) !== cut.get(workspaceProfileId) ||
          (ctx.epochs.get(workspaceProfileId) ?? 0) !== (epochCut.get(workspaceProfileId) ?? 0)
        )
          throw new StaleProfileReply();
        if (
          (method === "client.profile.select" || method === "client.session.create") &&
          workspaceProfileId !== params["profileId"]
        )
          throw new Error("private runtime returned a mismatched selected profile");
        if (
          method === "client.session.open" &&
          (!isRecord(workspaceValue["session"]) ||
            workspaceValue["session"]["id"] !== params["sessionId"])
        )
          throw new Error("private runtime returned a mismatched selected session");
      }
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
      if (
        profileId !== undefined &&
        method === "client.profile.delete" &&
        result["deleted"] === true
      ) {
        ctx.editorStates.delete(profileId);
        ctx.summaryVersions.set(profileId, sequence);
      }
      if (profileId !== undefined) {
        const fence = {
          profileId,
          sequence: profileFence,
          epoch,
          profileEpoch: ctx.epochs.get(profileId) ?? 0,
        };
        ctx.replyFences.set(result, fence);
        ctx.replyFences.set(view, fence);
        if (isRecord(result["snapshot"])) ctx.replyFences.set(result["snapshot"], fence);
      }
      if (workspaceProfileId !== undefined) {
        const fence = {
          profileId: workspaceProfileId,
          sequence: cut.get(workspaceProfileId),
          epoch,
          profileEpoch: ctx.epochs.get(workspaceProfileId) ?? 0,
          workspaceSequence: sequence,
        };
        ctx.replyFences.set(result, fence);
        if (isRecord(workspaceValue)) ctx.replyFences.set(workspaceValue, fence);
        if (isRecord(workspaceValue))
          ctx.savedCuts.set(workspaceValue, { generation: savedCut, order: savedOrder });
      }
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
