import { isPluginExecutionOrder } from "../../../runtime/src/profiles/plugin-order.ts";
import { isUnattendedRuns } from "../../../runtime/src/profiles/unattended.ts";
import { isProfilePluginSettings } from "../../../runtime/src/profiles/plugin-packages.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type {
  ProfileDraftInstructionsDetachResult,
  ProfileDraftInstructionsFollowResult,
  ProfileDraftInstructionsFreezeResult,
  ProfileDraftSaveResult,
} from "../../../runtime/src/profiles/drafts/types.ts";
import { resultObject } from "./wire.ts";
import { detachResult, followResult, freezeResult } from "./draft-results.ts";
import { definition } from "./profile-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";

export function instructionMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "previewInstructions"
  | "previewTools"
  | "getPluginSettings"
  | "getSavedPluginSettings"
  | "setPluginSettings"
  | "getPluginExecutionOrder"
  | "setPluginExecutionOrder"
  | "setPluginTools"
  | "setUnattendedRuns"
  | "setInstructionsText"
  | "setInstructionsFollowSource"
  | "freezeFollowedInstructions"
  | "detachInstructionsSource"
  | "revertAppearanceTheme"
  | "discardDraft"
  | "saveDraft"
> {
  const { call, cacheView, foreground, updateProfiles } = ctx;
  return {
    async previewTools(profileId): Promise<ControlObject> {
      const value = resultObject(await call("client.profile.tools.preview", { profileId }));
      if (value["status"] === "unavailable") return { status: "unavailable" };
      const tools = value["tools"];
      if (value["status"] !== "ready" || value["profileId"] !== profileId || !Array.isArray(tools))
        throw new Error("private runtime returned an invalid tool preview");
      return {
        status: "ready",
        profileId,
        tools: tools.map((item: unknown): ControlObject => {
          const tool = resultObject(item);
          const { name, source, basis, tokens } = tool;
          if (
            typeof name !== "string" ||
            (source !== "builtin" && source !== "plugin") ||
            (basis !== "definition" && basis !== "name") ||
            typeof tokens !== "number" ||
            !Number.isSafeInteger(tokens) ||
            tokens < 0
          )
            throw new Error("private runtime returned an invalid tool preview entry");
          return { name, source, basis, tokens };
        }),
      };
    },
    async previewInstructions(profileId): Promise<ControlObject> {
      const value = resultObject(await call("client.profile.instructions.preview", { profileId }));
      if (value["status"] === "unavailable") return { status: "unavailable" };
      const instructions = value["instructions"];
      const settingsRevision = value["settingsRevision"];
      const skillCount = value["skillCount"];
      const revisions = value["revisions"];
      const sources = value["sources"];
      if (
        value["status"] !== "ready" ||
        value["scope"] !== "current-draft-configuration-snapshot" ||
        value["profileId"] !== profileId ||
        typeof instructions !== "string" ||
        typeof settingsRevision !== "number" ||
        !Number.isSafeInteger(settingsRevision) ||
        settingsRevision < 0 ||
        typeof skillCount !== "number" ||
        !Number.isSafeInteger(skillCount) ||
        skillCount < 0 ||
        !Array.isArray(revisions) ||
        !Array.isArray(sources)
      )
        throw new Error("private runtime returned an invalid instruction preview");
      const checkedRevisions: ControlObject[] = revisions.map((item: unknown) => {
        const revision = resultObject(item);
        const id = revision["profileId"];
        const status = revision["status"];
        if (typeof id !== "string" || typeof status !== "string")
          throw new Error("private runtime returned an invalid instruction preview revision");
        if (status === "available") {
          const currentRevision = revision["revision"];
          if (typeof currentRevision !== "string")
            throw new Error("private runtime returned an invalid instruction preview revision");
          return { profileId: id, status, revision: currentRevision };
        }
        if (!["missing", "deleted", "corrupt", "unreadable"].includes(status))
          throw new Error("private runtime returned an invalid instruction preview revision");
        return { profileId: id, status };
      });
      const checkedSources: ControlObject[] = sources.map((item: unknown) => {
        const source = resultObject(item);
        const kind = source["kind"];
        const id = source["id"];
        if (
          (kind !== "profile-instructions" &&
            kind !== "skill-instructions" &&
            kind !== "rule-file" &&
            kind !== "rule-file-skipped") ||
          typeof id !== "string"
        )
          throw new Error("private runtime returned an invalid instruction preview source");
        return { kind, id };
      });
      return {
        status: "ready",
        scope: "current-draft-configuration-snapshot",
        profileId,
        instructions,
        settingsRevision,
        skillCount,
        revisions: checkedRevisions,
        sources: checkedSources,
      };
    },
    async getPluginSettings(profileId) {
      const value = resultObject(await call("client.profile.pluginSettings.get", { profileId }));
      if (!isProfilePluginSettings(value["settings"])) throw new Error("invalid plugin settings");
      cacheView(value);
      return value["settings"];
    },
    async getSavedPluginSettings(profileId) {
      const value = resultObject(
        await call("client.profile.pluginSettings.get", { profileId, saved: true }),
      );
      if (!isProfilePluginSettings(value["settings"])) throw new Error("invalid plugin settings");
      return value["settings"];
    },
    async setPluginSettings(profileId, settings, expectedGuard) {
      if (!isProfilePluginSettings(settings)) throw new Error("invalid plugin settings");
      cacheView(
        await call("client.profile.pluginSettings.set", { profileId, settings, expectedGuard }),
      );
    },
    async getPluginExecutionOrder(profileId) {
      const value = resultObject(await call("client.profile.pluginOrder.get", { profileId }));
      cacheView(value);
      const resolved = resultObject(value["executionOrder"]);
      if (
        !isPluginExecutionOrder(resolved["order"]) ||
        !Array.isArray(resolved["conflicts"]) ||
        !resolved["conflicts"].every((item: unknown) => typeof item === "string")
      )
        throw new Error("invalid plugin execution order");
      return { order: resolved["order"], conflicts: resolved["conflicts"] };
    },
    async setPluginExecutionOrder(profileId, order) {
      if (!isPluginExecutionOrder(order)) throw new Error("invalid plugin execution order");
      cacheView(
        await call("client.profile.pluginOrder.set", {
          profileId,
          order: order.map((entry) => ({ origin: entry.origin, packageId: entry.packageId })),
        }),
      );
    },
    async setUnattendedRuns(profileId, unattended) {
      if (!isUnattendedRuns(unattended)) throw new Error("invalid unattended run settings");
      cacheView(
        await call("client.profile.unattended.set", {
          profileId,
          unattended: {
            mode: unattended.mode,
            grantIds: [...unattended.grantIds],
            ...(unattended.packages === undefined ? {} : { packages: [...unattended.packages] }),
          },
        }),
      );
    },
    async setPluginTools(profileId, tools) {
      cacheView(await call("client.profile.pluginTools.set", { profileId, tools }));
    },
    async setInstructionsText(profileId, instructionText): Promise<void> {
      cacheView(
        await call("client.profile.instructions.set", { profileId, text: instructionText }),
      );
    },
    async setInstructionsFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftInstructionsFollowResult> {
      const value = resultObject(
        await call("client.profile.instructions.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return followResult(value["result"]);
    },
    async freezeFollowedInstructions(profileId): Promise<ProfileDraftInstructionsFreezeResult> {
      const value = resultObject(await call("client.profile.instructions.freeze", { profileId }));
      cacheView(value);
      return freezeResult(value["result"]);
    },
    async detachInstructionsSource(profileId): Promise<ProfileDraftInstructionsDetachResult> {
      const value = resultObject(await call("client.profile.instructions.detach", { profileId }));
      cacheView(value);
      return detachResult(value["result"]);
    },
    async revertAppearanceTheme(profileId): Promise<boolean> {
      const value = resultObject(await call("client.profile.theme.revert", { profileId }));
      cacheView(value);
      return value["changed"] === true;
    },
    async discardDraft(profileId): Promise<boolean> {
      const value = resultObject(await call("client.profile.discard", { profileId }));
      cacheView(value);
      return value["discarded"] === true;
    },
    async saveDraft(profileId): Promise<ProfileDraftSaveResult> {
      return foreground(async () => {
        const value = resultObject(await call("client.profile.save", { profileId }));
        cacheView(value);
        updateProfiles(value["profiles"]);
        const result = resultObject(value["result"]);
        if (result["status"] === "saved")
          return { status: "saved", profile: definition(result["profile"]) };
        if (result["status"] === "conflict" && Array.isArray(result["changedProfileIds"]))
          return { status: "conflict", changedProfileIds: result["changedProfileIds"] };
        if (result["status"] === "invalid" && typeof result["error"] === "string")
          return { status: "invalid", error: result["error"] };
        throw new Error("private runtime returned an invalid profile save result");
      });
    },
  };
}
