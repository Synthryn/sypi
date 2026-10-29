import { randomUUID } from "node:crypto";

import {
  parsePrivateProfileDraftGuard,
  type GuardedReply,
  type PrivateProfileDraftGuard,
  type ProfileDraftCatalog,
} from "../../../../packages/runtime/src/profiles/drafts.ts";
import { validateSidebarLayout } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { exportCoreProfile } from "../../../../packages/runtime/src/profiles/import-export.ts";
import {
  isProfilePluginSettings,
  profilePluginSettings,
} from "../../../../packages/runtime/src/profiles/plugin-packages.ts";
import { parseControlValue } from "../../../../packages/protocol/src/session-contract.ts";
import { contextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";
import type { ProfileEditorPeer } from "./editor.tsx";
import {
  isPluginExecutionOrder,
  resolvePluginExecutionOrder,
} from "../../../../packages/runtime/src/profiles/plugin-order.ts";

/** Binds editor operations to one client while leaving draft policy in the catalog. */
export function createProfileEditorPeer(
  catalog: ProfileDraftCatalog,
  clientId: string,
): ProfileEditorPeer {
  function state(profileId: string) {
    return catalog.getEditorState(clientId, profileId);
  }

  function success(
    profileId: string,
    status: "opened" | "updated" | "saved" | "discarded",
  ): GuardedReply<never> {
    const editorState = state(profileId);
    if (!editorState)
      return {
        result: { status: "unavailable", reason: "profile-unavailable", editorState: null },
      };
    return { result: { status, editorState } };
  }

  function check(profileId: string, expectedGuard: PrivateProfileDraftGuard) {
    const guard = parsePrivateProfileDraftGuard(expectedGuard);
    if (!guard || guard.profileId !== profileId)
      return { status: "invalid", reason: "invalid-input", editorState: state(profileId) } as const;
    return catalog.checkDraftGuard(clientId, profileId, guard);
  }

  return {
    async getPluginSettings(profileId) {
      catalog.openDraft(clientId, profileId);
      return profilePluginSettings(catalog.resolve(clientId, profileId));
    },
    async setPluginSettings(profileId, settings, expectedGuard) {
      if (!isProfilePluginSettings(settings)) throw new Error("invalid plugin settings");
      if (check(profileId, expectedGuard).status !== "ready")
        throw new Error("plugin settings draft changed");
      const draft = catalog.getDraft(clientId, profileId);
      if (!draft) throw new Error("profile draft unavailable");
      const section = draft.sections.pluginConfiguration;
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        pluginConfiguration: {
          ...section,
          local: {
            ...section?.local,
            hostSettings: parseControlValue(Buffer.from(`${JSON.stringify(settings)}\n`)),
          },
        },
      });
    },
    async getPluginExecutionOrder(profileId) {
      const order =
        catalog.resolve(clientId, profileId).sections.pluginConfiguration.values[
          "hostExecutionOrder"
        ] ?? [];
      if (!isPluginExecutionOrder(order)) throw new Error("invalid plugin execution order");
      return resolvePluginExecutionOrder(order, []);
    },
    async setPluginExecutionOrder(profileId, order) {
      if (!isPluginExecutionOrder(order)) throw new Error("invalid plugin execution order");
      const draft = catalog.getDraft(clientId, profileId);
      if (!draft) throw new Error("profile draft unavailable");
      const section = draft.sections.pluginConfiguration;
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        pluginConfiguration: {
          ...section,
          local: { ...section?.local, hostExecutionOrder: order.map((entry) => ({ ...entry })) },
        },
      });
    },
    getProfileEditorState: (profileId) => state(profileId) ?? undefined,
    async openProfileEditor(profileId, expectedGuard) {
      if (expectedGuard !== undefined) {
        const checked = check(profileId, expectedGuard);
        if (checked.status !== "ready") return { result: checked };
      } else {
        const editorState = state(profileId);
        if (!editorState)
          return {
            result: { status: "unavailable", reason: "profile-unavailable", editorState: null },
          };
        if (editorState.sidebar.status === "invalid")
          return {
            result: { status: "invalid", reason: editorState.sidebar.reason, editorState },
          };
        catalog.openDraft(clientId, profileId);
      }
      return success(profileId, "opened");
    },
    async setSidebarLayout(profileId, expectedGuard, sidebar) {
      if (sidebar !== null) {
        const validated = validateSidebarLayout(sidebar);
        if (validated.status !== "valid")
          return {
            result: {
              status: "invalid",
              reason: validated.status === "invalid" ? validated.reason : "invalid-input",
              editorState: state(profileId),
            },
          };
      }
      const checked = check(profileId, expectedGuard);
      if (checked.status !== "ready") return { result: checked };
      const draft = catalog.getDraft(clientId, profileId);
      if (!draft) throw new Error("guarded profile draft disappeared");
      const appearance = draft.sections.appearance ?? {};
      const local = { ...appearance.local };
      if (sidebar === null) Reflect.deleteProperty(local, "sidebar");
      else
        local["sidebar"] = {
          version: sidebar.version,
          ...(sidebar.rails === undefined ? {} : { rails: structuredClone(sidebar.rails) }),
          modules: sidebar.modules.map((module) => ({ ...module })),
        };
      try {
        catalog.updateDraft(clientId, profileId, {
          ...draft.sections,
          appearance: { ...appearance, local },
        });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        return {
          result: {
            status: "invalid",
            reason:
              error.message === "invalid-sidebar" || error.message === "unsupported-sidebar-version"
                ? error.message
                : "invalid-input",
            editorState: state(profileId),
          },
        };
      }
      return success(profileId, "updated");
    },
    async saveProfileEditor(profileId, expectedGuard) {
      const checked = check(profileId, expectedGuard);
      if (checked.status !== "ready") return { result: checked };
      const saved = catalog.saveDraft(clientId, profileId);
      if (saved.status === "saved") return success(profileId, "saved");
      if (saved.status === "conflict")
        return {
          result: {
            status: "conflict",
            reason: "dependency-changed",
            editorState: state(profileId),
          },
        };
      return {
        result: {
          status: "invalid",
          reason:
            saved.error === "invalid-sidebar" || saved.error === "unsupported-sidebar-version"
              ? saved.error
              : "invalid-input",
          editorState: state(profileId),
        },
      };
    },
    async discardProfileEditor(profileId, expectedGuard) {
      const checked = check(profileId, expectedGuard);
      if (checked.status !== "ready") return { result: checked };
      catalog.discardDraft(clientId, profileId);
      return success(profileId, "discarded");
    },
    async exportProfile(profileId) {
      return exportCoreProfile(catalog.resolve(clientId, profileId));
    },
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
    async setContextSettings(profileId, patch) {
      const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
      const local = { ...draft.sections.context?.local, ...patch.updates };
      for (const field of patch.clear ?? []) Reflect.deleteProperty(local, field);
      contextSettings(local);
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        context: { ...draft.sections.context, local },
      });
      return catalog.resolve(clientId, profileId);
    },
    async setContextSource(profileId, action, sourceProfileId) {
      catalog.openDraft(clientId, profileId);
      const result =
        action === "follow"
          ? catalog.setContextFollowSource(clientId, profileId, sourceProfileId ?? "")
          : action === "freeze"
            ? catalog.freezeFollowedContext(clientId, profileId)
            : catalog.detachContextSource(clientId, profileId);
      if (!["updated", "frozen", "detached"].includes(result.status))
        throw new Error(`Context source ${result.status}`);
      return catalog.resolve(clientId, profileId);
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
    getContextSourceKind: (profileId) => catalog.getContextSourceKind(clientId, profileId),
    getContextFollowSourceId: (profileId) => catalog.getContextFollowSourceId(clientId, profileId),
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
