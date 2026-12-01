import type {
  ProfileDraftAuthReferencesDetachResult,
  ProfileDraftAuthReferencesFreezeResult,
  ProfileDraftAuthReferencesFollowResult,
  ProfileDraftAppearanceDetachResult,
  ProfileDraftAppearanceFreezeResult,
  ProfileDraftAppearanceFollowResult,
  ProfileDraftNameResult,
  ProfileDraftPluginConfigurationDetachResult,
  ProfileDraftPluginConfigurationFollowResult,
  ProfileDraftPluginConfigurationFreezeResult,
  ProfileDraftSkillsFollowResult,
  ProfileDraftSkillsFreezeResult,
  ProfileDraftSkillsDetachResult,
} from "../../../runtime/src/profiles/drafts/types.ts";
import type { ResolvedProfile } from "../../../runtime/src/profiles/resolve.ts";
import { resultObject } from "./wire.ts";
import { skillIds } from "./skills-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";

export function draftMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "loadDraft"
  | "openDraft"
  | "resolveDraft"
  | "getDraftName"
  | "updateDraftName"
  | "hasUnsavedChanges"
  | "setAppearanceTheme"
  | "setAppearanceSettings"
  | "getAuthReferencesSourceKind"
  | "getAuthReferencesFollowSourceId"
  | "setAuthReferencesFollowSource"
  | "freezeFollowedAuthReferences"
  | "detachAuthReferencesSource"
  | "getAppearanceSourceKind"
  | "getAppearanceFollowSourceId"
  | "setAppearanceFollowSource"
  | "freezeFollowedAppearance"
  | "detachAppearanceSource"
  | "getPluginConfigurationSourceKind"
  | "getPluginConfigurationFollowSourceId"
  | "setPluginConfigurationFollowSource"
  | "freezeFollowedPluginConfiguration"
  | "detachPluginConfigurationSource"
  | "getContextSourceKind"
  | "getContextFollowSourceId"
  | "getSkillsSourceKind"
  | "getSkillsFollowSourceId"
  | "setSkillsSelection"
  | "clearSkillsSelection"
  | "setSkillsFollowSource"
  | "freezeFollowedSkills"
  | "detachSkillsSource"
  | "getInstructionsSourceKind"
  | "getInstructionsFollowSourceId"
> {
  const { cacheView, call, current, views, skillProfileMutation } = ctx;
  return {
    async loadDraft(profileId): Promise<ResolvedProfile> {
      return cacheView(await call("client.profile.open", { profileId })).resolved;
    },
    async openDraft(profileId): Promise<void> {
      await this.loadDraft(profileId);
    },
    resolveDraft: (profileId) => current(profileId).resolved,
    getDraftName: (profileId) => views.get(profileId)?.draftName,
    async updateDraftName(profileId, displayName): Promise<ProfileDraftNameResult> {
      const value = resultObject(await call("client.profile.name.set", { profileId, displayName }));
      cacheView(value);
      const result = resultObject(value["result"]);
      if (result["status"] === "updated") return { status: "updated" };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile name result");
    },
    hasUnsavedChanges: (profileId) => current(profileId).hasUnsavedChanges,
    async setAppearanceTheme(profileId, theme): Promise<void> {
      cacheView(await call("client.profile.theme.set", { profileId, theme }));
    },
    async setAppearanceSettings(profileId, patch): Promise<ResolvedProfile> {
      return cacheView(
        await call("client.profile.appearance.settings.set", { profileId, ...patch }),
      ).resolved;
    },
    getAuthReferencesSourceKind: (profileId) => views.get(profileId)?.authReferencesSourceKind,
    getAuthReferencesFollowSourceId: (profileId) =>
      views.get(profileId)?.authReferencesFollowSourceId,
    async setAuthReferencesFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftAuthReferencesFollowResult> {
      const value = resultObject(
        await call("client.profile.authReferences.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftAuthReferencesFollowResult;
    },
    async freezeFollowedAuthReferences(profileId): Promise<ProfileDraftAuthReferencesFreezeResult> {
      const value = resultObject(await call("client.profile.authReferences.freeze", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAuthReferencesFreezeResult;
    },
    async detachAuthReferencesSource(profileId): Promise<ProfileDraftAuthReferencesDetachResult> {
      const value = resultObject(await call("client.profile.authReferences.detach", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAuthReferencesDetachResult;
    },
    getAppearanceSourceKind: (profileId) => views.get(profileId)?.sourceKind,
    getAppearanceFollowSourceId: (profileId) => views.get(profileId)?.followSourceId,
    async setAppearanceFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftAppearanceFollowResult> {
      const value = resultObject(
        await call("client.profile.appearance.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftAppearanceFollowResult;
    },
    async freezeFollowedAppearance(profileId): Promise<ProfileDraftAppearanceFreezeResult> {
      const value = resultObject(await call("client.profile.appearance.freeze", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAppearanceFreezeResult;
    },
    async detachAppearanceSource(profileId): Promise<ProfileDraftAppearanceDetachResult> {
      const value = resultObject(await call("client.profile.appearance.detach", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAppearanceDetachResult;
    },
    getPluginConfigurationSourceKind: (profileId) =>
      views.get(profileId)?.pluginConfigurationSourceKind,
    getPluginConfigurationFollowSourceId: (profileId) =>
      views.get(profileId)?.pluginConfigurationFollowSourceId,
    async setPluginConfigurationFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftPluginConfigurationFollowResult> {
      const value = resultObject(
        await call("client.profile.pluginConfiguration.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftPluginConfigurationFollowResult;
    },
    async freezeFollowedPluginConfiguration(
      profileId,
    ): Promise<ProfileDraftPluginConfigurationFreezeResult> {
      const value = resultObject(
        await call("client.profile.pluginConfiguration.freeze", { profileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftPluginConfigurationFreezeResult;
    },
    async detachPluginConfigurationSource(
      profileId,
    ): Promise<ProfileDraftPluginConfigurationDetachResult> {
      const value = resultObject(
        await call("client.profile.pluginConfiguration.detach", { profileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftPluginConfigurationDetachResult;
    },
    getContextSourceKind: (profileId) => views.get(profileId)?.contextSourceKind,
    getContextFollowSourceId: (profileId) => views.get(profileId)?.contextFollowSourceId,
    getSkillsSourceKind: (profileId) => views.get(profileId)?.skillsSourceKind,
    getSkillsFollowSourceId: (profileId) => views.get(profileId)?.skillsFollowSourceId,
    async setSkillsSelection(profileId, selectedSkillIds) {
      await skillProfileMutation("set", profileId, {
        selectedSkillIds: skillIds(selectedSkillIds),
      });
    },
    async clearSkillsSelection(profileId) {
      await skillProfileMutation("clear", profileId);
    },
    async setSkillsFollowSource(profileId, sourceProfileId) {
      return (await skillProfileMutation("follow", profileId, {
        sourceProfileId,
      })) as ProfileDraftSkillsFollowResult;
    },
    async freezeFollowedSkills(profileId) {
      return (await skillProfileMutation("freeze", profileId)) as ProfileDraftSkillsFreezeResult;
    },
    async detachSkillsSource(profileId) {
      return (await skillProfileMutation("detach", profileId)) as ProfileDraftSkillsDetachResult;
    },
    getInstructionsSourceKind: (profileId) => views.get(profileId)?.instructionsSourceKind,
    getInstructionsFollowSourceId: (profileId) => views.get(profileId)?.instructionsFollowSourceId,
  };
}
