import { randomUUID } from "node:crypto";

import type { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { ProfileEditorPeer } from "./editor.tsx";

/** Binds editor operations to one client while leaving draft policy in the catalog. */
export function createProfileEditorPeer(
  catalog: ProfileDraftCatalog,
  clientId: string,
): ProfileEditorPeer {
  return {
    openDraft: (profileId) => {
      catalog.openDraft(clientId, profileId);
    },
    resolveDraft: (profileId) => catalog.resolve(clientId, profileId),
    getDraftName: (profileId) => catalog.getDraftName(clientId, profileId),
    updateDraftName: (profileId, displayName) =>
      catalog.updateDraftName(clientId, profileId, displayName),
    hasUnsavedChanges: (profileId) => catalog.hasUnsavedChanges(clientId, profileId),
    setAppearanceTheme(profileId, theme): void {
      const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        appearance: {
          ...draft.sections.appearance,
          local: { ...draft.sections.appearance?.local, theme },
        },
      });
    },
    getAuthReferencesSourceKind: (profileId) =>
      catalog.getAuthReferencesSourceKind(clientId, profileId),
    getAuthReferencesFollowSourceId: (profileId) =>
      catalog.getAuthReferencesFollowSourceId(clientId, profileId),
    setAuthReferencesFollowSource(profileId, sourceProfileId) {
      catalog.openDraft(clientId, profileId);
      return catalog.setAuthReferencesFollowSource(clientId, profileId, sourceProfileId);
    },
    freezeFollowedAuthReferences: (profileId) =>
      catalog.freezeFollowedAuthReferences(clientId, profileId),
    detachAuthReferencesSource: (profileId) =>
      catalog.detachAuthReferencesSource(clientId, profileId),
    getAppearanceSourceKind: (profileId) => catalog.getAppearanceSourceKind(clientId, profileId),
    getAppearanceFollowSourceId: (profileId) =>
      catalog.getAppearanceFollowSourceId(clientId, profileId),
    setAppearanceFollowSource(profileId, sourceProfileId) {
      catalog.openDraft(clientId, profileId);
      return catalog.setAppearanceFollowSource(clientId, profileId, sourceProfileId);
    },
    freezeFollowedAppearance: (profileId) => catalog.freezeFollowedAppearance(clientId, profileId),
    detachAppearanceSource: (profileId) => catalog.detachAppearanceSource(clientId, profileId),
    getPluginConfigurationSourceKind: (profileId) =>
      catalog.getPluginConfigurationSourceKind(clientId, profileId),
    getPluginConfigurationFollowSourceId: (profileId) =>
      catalog.getPluginConfigurationFollowSourceId(clientId, profileId),
    setPluginConfigurationFollowSource(profileId, sourceProfileId) {
      catalog.openDraft(clientId, profileId);
      return catalog.setPluginConfigurationFollowSource(clientId, profileId, sourceProfileId);
    },
    freezeFollowedPluginConfiguration: (profileId) =>
      catalog.freezeFollowedPluginConfiguration(clientId, profileId),
    detachPluginConfigurationSource: (profileId) =>
      catalog.detachPluginConfigurationSource(clientId, profileId),
    getSkillsSourceKind: (profileId) => catalog.getSkillsSourceKind(clientId, profileId),
    getSkillsFollowSourceId: (profileId) => catalog.getSkillsFollowSourceId(clientId, profileId),
    setSkillsSelection(profileId, selectedSkillIds) {
      const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        skills: {
          ...draft.sections.skills,
          local: { ...draft.sections.skills?.local, selectedSkillIds: [...selectedSkillIds] },
        },
      });
    },
    clearSkillsSelection(profileId) {
      const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
      const skills = { ...draft.sections.skills },
        local = { ...skills.local };
      Reflect.deleteProperty(local, "selectedSkillIds");
      if (Object.keys(local).length) skills.local = local;
      else Reflect.deleteProperty(skills, "local");
      catalog.updateDraft(clientId, profileId, { ...draft.sections, skills });
    },
    setSkillsFollowSource(profileId, sourceProfileId) {
      catalog.openDraft(clientId, profileId);
      return catalog.setSkillsFollowSource(clientId, profileId, sourceProfileId);
    },
    freezeFollowedSkills: (profileId) => catalog.freezeFollowedSkills(clientId, profileId),
    detachSkillsSource: (profileId) => catalog.detachSkillsSource(clientId, profileId),
    getInstructionsSourceKind: (profileId) =>
      catalog.getInstructionsSourceKind(clientId, profileId),
    getInstructionsFollowSourceId: (profileId) =>
      catalog.getInstructionsFollowSourceId(clientId, profileId),
    setInstructionsText(profileId, text): void {
      const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        instructions: {
          ...draft.sections.instructions,
          local: { ...draft.sections.instructions?.local, text },
        },
      });
    },
    setInstructionsFollowSource(profileId, sourceProfileId) {
      catalog.openDraft(clientId, profileId);
      return catalog.setInstructionsFollowSource(clientId, profileId, sourceProfileId);
    },
    freezeFollowedInstructions: (profileId) =>
      catalog.freezeFollowedInstructions(clientId, profileId),
    detachInstructionsSource: (profileId) => catalog.detachInstructionsSource(clientId, profileId),
    revertAppearanceTheme(profileId): boolean {
      const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
      const appearance = draft?.sections.appearance;
      const local = appearance?.local;
      if (!draft || !appearance || !local || !Object.hasOwn(local, "theme")) return false;
      const remainingLocal = { ...local };
      Reflect.deleteProperty(remainingLocal, "theme");
      const nextAppearance = { ...appearance, local: remainingLocal };
      if (Object.keys(remainingLocal).length === 0) Reflect.deleteProperty(nextAppearance, "local");
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        appearance: nextAppearance,
      });
      return true;
    },
    discardDraft: (profileId) => catalog.discardDraft(clientId, profileId),
    saveDraft: (profileId) => catalog.saveDraft(clientId, profileId),
    createProfile: (displayName) => catalog.createProfile(randomUUID(), displayName),
    deleteProfile: (profileId) => catalog.deleteProfile(profileId),
    saveDraftAsCopy: (sourceProfileId, displayName) =>
      catalog.saveDraftAsCopy(clientId, sourceProfileId, randomUUID(), displayName),
  };
}
