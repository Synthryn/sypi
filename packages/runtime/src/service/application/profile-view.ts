import type { ProfileDraftCatalog } from "../../profiles/drafts.ts";
import { OPTIONAL_APPEARANCE_SCHEMA_FIELDS } from "../../profiles/appearance-settings.ts";
import type { ProfileDefinition, SectionSchemas } from "../../profiles/resolve.ts";
import type { PrivateRuntimeProvider, PrivateRuntimeProfileSummary } from "../application.ts";
import { nextMessageDestination } from "./session-state.ts";

export const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      credentialReference: { kind: "string", binding: "credential" },
      modelReference: { kind: "string", binding: "model" },
      providerChoice: { kind: "customization", selection: "provider" },
      modelControls: { kind: "string" },
    },
  },
  appearance: {
    kind: "object",
    fields: {
      theme: { kind: "string", required: true },
      ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS,
      hostLayout: { kind: "customization", selection: "layout" },
    },
  },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

export function defaultSections(
  provider: PrivateRuntimeProvider | undefined,
): ProfileDefinition["sections"] {
  return {
    ...(provider === undefined
      ? {}
      : {
          authReferences: {
            local: {
              credentialReference: provider.credentialReference,
              modelReference: provider.modelReference,
            },
          },
        }),
    appearance: { local: { theme: "dark" } },
  };
}

export function profileSummary(profile: ProfileDefinition): PrivateRuntimeProfileSummary {
  return { id: profile.id, label: profile.displayName, revision: profile.revision };
}

export function resolvedView(
  catalog: ProfileDraftCatalog,
  clientId: string,
  profileId: string,
  providers: readonly PrivateRuntimeProvider[],
  selectionToken: (profileId: string, clientId: string) => string,
) {
  const editorState = catalog.getEditorState(clientId, profileId);
  if (editorState?.sidebar.status === "invalid")
    return {
      result: { status: "invalid", reason: editorState.sidebar.reason, editorState },
      editorState,
    };
  return {
    editorState,
    selectionRevision: selectionToken(profileId, clientId),
    profile: catalog.resolve(clientId, profileId),
    nextDestination: nextMessageDestination(catalog, clientId, profileId, providers),
    draftName: catalog.getDraftName(clientId, profileId),
    authReferencesSourceKind: catalog.getAuthReferencesSourceKind(clientId, profileId) ?? "none",
    authReferencesFollowSourceId:
      catalog.getAuthReferencesFollowSourceId(clientId, profileId) ?? null,
    appearanceSourceKind: catalog.getAppearanceSourceKind(clientId, profileId) ?? "none",
    appearanceFollowSourceId: catalog.getAppearanceFollowSourceId(clientId, profileId) ?? null,
    pluginConfigurationSourceKind:
      catalog.getPluginConfigurationSourceKind(clientId, profileId) ?? "none",
    pluginConfigurationFollowSourceId:
      catalog.getPluginConfigurationFollowSourceId(clientId, profileId) ?? null,
    instructionsSourceKind: catalog.getInstructionsSourceKind(clientId, profileId) ?? "none",
    instructionsFollowSourceId: catalog.getInstructionsFollowSourceId(clientId, profileId) ?? null,
    contextSourceKind: catalog.getContextSourceKind(clientId, profileId) ?? "none",
    contextFollowSourceId: catalog.getContextFollowSourceId(clientId, profileId) ?? null,
    skillsSourceKind: catalog.getSkillsSourceKind(clientId, profileId) ?? "none",
    skillsFollowSourceId: catalog.getSkillsFollowSourceId(clientId, profileId) ?? null,
    hasUnsavedChanges: catalog.hasUnsavedChanges(clientId, profileId),
  };
}
