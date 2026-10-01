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
    discardDraft: (profileId) => catalog.discardDraft(clientId, profileId),
    saveDraft: (profileId) => catalog.saveDraft(clientId, profileId),
    createProfile: (displayName) => catalog.createProfile(randomUUID(), displayName),
    deleteProfile: (profileId) => catalog.deleteProfile(profileId),
    saveDraftAsCopy: (sourceProfileId, displayName) =>
      catalog.saveDraftAsCopy(clientId, sourceProfileId, randomUUID(), displayName),
  };
}
