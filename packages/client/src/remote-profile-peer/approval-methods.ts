import { isDeepStrictEqual } from "node:util";
import { validateGrantSelector } from "../../../runtime/src/permissions/grants.ts";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type {
  CommandApprovalMode,
  RuntimeCommandSettingsSummary,
} from "../../../runtime/src/sessions/command-execution.ts";
import {
  parseApprovalOffers,
  parseMcpApprovalPending,
  parsePluginApproval,
  parseGrantDecision,
  parseProfileGrants,
} from "./approval-wire.ts";
import { wireParams, resultObject } from "./wire.ts";
import { privateRuntimeCommandSettings } from "./command-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

export function approvalMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "getApprovalOffers"
  | "getCommandApprovalOffers"
  | "getMcpApprovalOffers"
  | "decideMcpApproval"
  | "onPluginApproval"
  | "getPluginApprovalOffers"
  | "decidePluginApproval"
  | "reviewApproval"
  | "decideApproval"
  | "decideCommandApproval"
  | "noteCommandDenial"
  | "allowCommandForSession"
  | "listProfileGrants"
  | "revokeProfileGrant"
  | "migrateLegacyCommandGrant"
  | "setCommandApprovalMode"
  | "revokeCommandGrant"
> {
  const { call, decideMcpConsent, connection } = ctx;
  return {
    async getApprovalOffers(approval) {
      return parseApprovalOffers(
        await call("client.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "file",
      );
    },
    async getCommandApprovalOffers(target) {
      return parseApprovalOffers(
        await call("client.command.approval.offers.get", { target }),
        target.approvalId,
        target.execution.profileId,
        "command",
      );
    },
    async getMcpApprovalOffers(approval) {
      approval = parseMcpApprovalPending(approval);
      return parseApprovalOffers(
        await call("client.mcp.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "mcp",
      );
    },
    async decideMcpApproval(approval, decision, choice) {
      await decideMcpConsent(parseMcpApprovalPending(approval), decision, choice);
    },
    onPluginApproval(listener) {
      return connection.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (
          envelope.kind !== "notification" ||
          envelope.method !== "runtime.plugin.approval.pending"
        )
          return;
        listener(parsePluginApproval(envelope.params));
      });
    },
    async getPluginApprovalOffers(approval) {
      approval = parsePluginApproval(approval);
      return parseApprovalOffers(
        await call("client.plugin.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "plugin",
      );
    },
    async decidePluginApproval(approval, decision, choice) {
      approval = parsePluginApproval(approval);
      if (!["deny", "allow-once", "always-workspace", "always-all"].includes(decision))
        throw new Error("invalid consent decision");
      if (!choice) {
        if (decision !== "deny" && decision !== "allow-once")
          throw new Error("persistent consent requires displayed offers");
        const displayed = parseApprovalOffers(
          await call("client.plugin.approval.offers.get", { approval }),
          approval.approvalId,
          approval.execution.profileId,
          "plugin",
        );
        choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      }
      if (
        choice.displayed.approvalId !== approval.approvalId ||
        choice.displayed.profileId !== approval.execution.profileId
      )
        throw new Error("displayed approval changed");
      parseGrantDecision(
        await call("client.plugin.approval.decide", {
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
    },
    async reviewApproval(approval, selection) {
      const reply = await call("client.approval.review", { approval, selection });
      if (
        !isRecord(reply) ||
        typeof reply["digest"] !== "string" ||
        typeof reply["review"] !== "string"
      )
        throw new Error("invalid approval review");
      return { digest: reply["digest"], review: reply["review"] };
    },
    async decideApproval(approval, decision, choice, selectionDigest): Promise<void> {
      if (
        typeof decision !== "string" ||
        !["deny", "allow-once", "always-workspace", "always-all"].includes(decision)
      )
        throw new Error("invalid consent decision");
      if (!choice) {
        if (decision !== "deny" && decision !== "allow-once")
          throw new Error("persistent consent requires displayed offers");
        const displayed = parseApprovalOffers(
          await call("client.approval.offers.get", { approval }),
          approval.approvalId,
          approval.execution.profileId,
          "file",
        );
        choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      }
      if (
        choice.displayed.approvalId !== approval.approvalId ||
        choice.displayed.profileId !== approval.execution.profileId
      )
        throw new Error("displayed approval changed");
      parseGrantDecision(
        await call("client.approval.decide", {
          approval,
          decision,
          offerId: choice.offerId,
          revision: choice.displayed.revision,
          expectedEpoch: choice.displayed.epoch,
          highRiskConfirmed: choice.highRiskConfirmed,
          ...(selectionDigest === undefined ? {} : { selectionDigest }),
        }),
        decision,
        choice,
      );
    },
    async decideCommandApproval(target, decision, choice): Promise<void> {
      if (
        typeof decision !== "string" ||
        !["deny", "allow-once", "always-workspace", "always-all"].includes(decision)
      )
        throw new Error("invalid consent decision");
      if (!choice) {
        if (decision !== "deny" && decision !== "allow-once")
          throw new Error("persistent consent requires displayed offers");
        const displayed = parseApprovalOffers(
          await call("client.command.approval.offers.get", { target }),
          target.approvalId,
          target.execution.profileId,
          "command",
        );
        choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      }
      if (
        choice.displayed.approvalId !== target.approvalId ||
        choice.displayed.profileId !== target.execution.profileId
      )
        throw new Error("displayed approval changed");
      parseGrantDecision(
        await call("client.command.approval.decide", {
          target,
          decision,
          offerId: choice.offerId,
          revision: choice.displayed.revision,
          expectedEpoch: choice.displayed.epoch,
          highRiskConfirmed: choice.highRiskConfirmed,
        }),
        decision,
        choice,
      );
    },
    async noteCommandDenial(approvalId, note): Promise<void> {
      await call("client.approval.note", { approvalId, note });
    },
    async allowCommandForSession(target): Promise<void> {
      const displayed = parseApprovalOffers(
        await call("client.command.approval.offers.get", { target }),
        target.approvalId,
        target.execution.profileId,
        "command",
      );
      if (displayed.persistentUnavailableReason !== null)
        throw new Error(displayed.persistentUnavailableReason);
      const choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      parseGrantDecision(
        await call("client.command.approval.session", {
          target,
          offerId: choice.offerId,
          revision: displayed.revision,
          expectedEpoch: displayed.epoch,
          highRiskConfirmed: false,
        }),
        "allow-once",
        choice,
      );
    },
    async listProfileGrants(profileId) {
      return parseProfileGrants(await call("client.profile.grants.list", { profileId }), profileId);
    },
    async revokeProfileGrant(displayed, grant) {
      if (
        !displayed.grants.some((item) => isDeepStrictEqual(item, grant)) ||
        grant.profileId !== displayed.profileId ||
        grant.status !== "active"
      )
        throw new Error("displayed grant changed");
      const result = parseProfileGrants(
        await call("client.profile.grants.revoke", {
          profileId: displayed.profileId,
          incarnation: displayed.incarnation,
          expectedEpoch: displayed.epoch,
          grantId: grant.id,
          expectedRevision: grant.revision,
        }),
        displayed.profileId,
      );
      const revoked = result.grants.find((item) => item.id === grant.id);
      if (
        result.incarnation !== displayed.incarnation ||
        result.epoch !== displayed.epoch + 1 ||
        !revoked ||
        revoked.status !== "revoked" ||
        revoked.revision !== grant.revision + 1 ||
        !isDeepStrictEqual(revoked.selector, grant.selector) ||
        !isDeepStrictEqual(revoked.scope, grant.scope)
      )
        throw new Error("revocation identity changed");
      return result;
    },
    async migrateLegacyCommandGrant(displayed, sourceId, selector, scope, highRiskConfirmed) {
      if (
        !displayed.legacySources.some(
          (source) => source.sourceId === sourceId && source.status === "configured",
        )
      )
        throw new Error("displayed legacy authority changed");
      validateGrantSelector(selector, scope);
      const expected = wireParams({ selector, scope });
      const result = parseProfileGrants(
        await call("client.command.grant.migrate", {
          profileId: displayed.profileId,
          sourceId,
          selector,
          scope,
          highRiskConfirmed,
          incarnation: displayed.incarnation,
          expectedEpoch: displayed.epoch,
        }),
        displayed.profileId,
      );
      if (
        result.incarnation !== displayed.incarnation ||
        result.epoch !== displayed.epoch + 1 ||
        !result.legacySources.some(
          (source) => source.sourceId === sourceId && source.status === "migrated",
        ) ||
        !result.grants.some(
          (grant) =>
            grant.status === "active" &&
            isDeepStrictEqual(grant.selector, expected["selector"]) &&
            isDeepStrictEqual(grant.scope, expected["scope"]),
        )
      )
        throw new Error("migration identity changed");
      return result;
    },
    async setCommandApprovalMode(
      mode: CommandApprovalMode,
    ): Promise<RuntimeCommandSettingsSummary> {
      return privateRuntimeCommandSettings(
        resultObject(await call("client.command.approval.mode.set", { mode }))["settings"],
      );
    },
    async revokeCommandGrant(grantId: string): Promise<RuntimeCommandSettingsSummary> {
      const value = resultObject(await call("client.command.grant.revoke", { grantId }));
      if (value["revoked"] !== true)
        throw new Error("command grant revocation was not acknowledged");
      return privateRuntimeCommandSettings(value["settings"]);
    },
  };
}
