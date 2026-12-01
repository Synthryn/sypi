import {
  snapshotSection,
  type ProfileDefinition,
  type ProfileDraft,
  type ProfileEntry,
  type ProfileSection,
  type ResolvedProfile,
} from "../resolve.ts";
import {
  type DraftRecord,
  type FollowSourceCheck,
  type ProfileDraftAppearanceDetachResult,
  type ProfileDraftAppearanceFollowResult,
  type ProfileDraftAppearanceFreezeResult,
  type ProfileDraftAuthReferencesDetachResult,
  type ProfileDraftAuthReferencesFollowResult,
  type ProfileDraftAuthReferencesFreezeResult,
  type ProfileDraftInstructionsDetachResult,
  type ProfileDraftInstructionsFollowResult,
  type ProfileDraftInstructionsFreezeResult,
  type ProfileDraftPluginConfigurationDetachResult,
  type ProfileDraftPluginConfigurationFollowResult,
  type ProfileDraftPluginConfigurationFreezeResult,
  type ProfileRevision,
  type SourceMutationCheck,
} from "./types.ts";

/** The catalog operations section-source edits need, passed in so these functions stay free of the catalog's private state. */
export interface SectionSourceHost {
  readonly profiles: () => ReadonlyMap<string, ProfileEntry>;
  readonly checkId: (id: string, kind: "client" | "profile") => void;
  readonly draftRecord: (clientId: string, profileId: string) => DraftRecord | undefined;
  readonly changedRevisions: (revisions: ReadonlyMap<string, ProfileRevision>) => string[];
  readonly editableDefinition: (profileId: string) => ProfileDefinition;
  readonly resolve: (profileId: string, draft?: ProfileDraft) => ResolvedProfile;
  readonly makeDraft: (sections: ProfileDefinition["sections"]) => ProfileDraft;
  readonly updateDraft: (
    clientId: string,
    profileId: string,
    sections: ProfileDefinition["sections"],
  ) => ProfileDraft;
}

export function setAppearanceFollowSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
  sourceProfileId: string,
): ProfileDraftAppearanceFollowResult {
  const check = checkFollowSource(host, clientId, profileId, sourceProfileId, "appearance");
  if (check.status !== "ready") return check;
  const { record } = check;

  try {
    const draft = host.updateDraft(clientId, profileId, {
      ...record.draft.sections,
      appearance: {
        ...record.draft.sections.appearance,
        source: { kind: "follow", profileId: sourceProfileId, section: "appearance" },
      },
    });
    const resolved = host.resolve(profileId, draft);
    return resolved.draftError
      ? {
          status: "invalid",
          reason: resolved.draftError.startsWith("section inheritance cycle at ")
            ? "cycle"
            : "invalid-draft",
          error: resolved.draftError,
        }
      : { status: "updated" };
  } catch (error) {
    if (error instanceof TypeError)
      return { status: "invalid", reason: "invalid-draft", error: error.message };
    throw error;
  }
}

export function freezeFollowedAppearance(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
): ProfileDraftAppearanceFreezeResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;

  try {
    if (host.resolve(profileId, record.draft).draftError)
      return { status: "invalid", error: "profile draft is invalid" };

    const appearance = record.draft.sections.appearance;
    const source = appearance?.source;
    if (source?.kind !== "follow") return { status: "not-followed" };

    host.editableDefinition(source.profileId);
    const followed = host.resolve(source.profileId);
    host.updateDraft(clientId, profileId, {
      ...record.draft.sections,
      appearance: {
        ...appearance,
        source: { kind: "snapshot", section: snapshotSection(followed.sections[source.section]) },
      },
    });
    return { status: "frozen" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function detachAppearanceSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
): ProfileDraftAppearanceDetachResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;

  try {
    const appearance = record.draft.sections.appearance;
    if (!appearance?.source || appearance.source.kind === "none") return { status: "not-attached" };
    host.updateDraft(clientId, profileId, {
      ...record.draft.sections,
      appearance: { ...appearance, source: { kind: "none" } },
    });
    return { status: "detached" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function setAuthReferencesFollowSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
  sourceProfileId: string,
): ProfileDraftAuthReferencesFollowResult {
  const check = checkFollowSource(host, clientId, profileId, sourceProfileId, "auth reference");
  if (check.status !== "ready") return check;
  const { record } = check;

  const sections = {
    ...record.draft.sections,
    authReferences: {
      ...record.draft.sections.authReferences,
      source: {
        kind: "follow" as const,
        profileId: sourceProfileId,
        section: "authReferences" as const,
      },
    },
  };
  const candidate = host.makeDraft(sections);
  const resolved = host.resolve(profileId, candidate);
  if (resolved.draftError)
    return {
      status: "invalid",
      reason: resolved.draftError.startsWith("section inheritance cycle at ")
        ? "cycle"
        : "invalid-draft",
      error: resolved.draftError,
    };

  host.updateDraft(clientId, profileId, sections);
  return { status: "updated" };
}

export function freezeFollowedAuthReferences(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
): ProfileDraftAuthReferencesFreezeResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;

  try {
    if (host.resolve(profileId, record.draft).draftError)
      return { status: "invalid", error: "profile draft is invalid" };

    const authReferences = record.draft.sections.authReferences;
    const source = authReferences?.source;
    if (source?.kind !== "follow") return { status: "not-followed" };

    host.editableDefinition(source.profileId);
    const followed = host.resolve(source.profileId);
    const sections = {
      ...record.draft.sections,
      authReferences: {
        ...authReferences,
        source: {
          kind: "snapshot" as const,
          section: snapshotSection(followed.sections[source.section]),
        },
      },
    };
    const candidate = host.makeDraft(sections);
    if (host.resolve(profileId, candidate).draftError)
      return { status: "invalid", error: "profile draft is invalid" };

    host.updateDraft(clientId, profileId, sections);
    return { status: "frozen" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function detachAuthReferencesSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
): ProfileDraftAuthReferencesDetachResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;

  try {
    const authReferences = record.draft.sections.authReferences;
    if (!authReferences?.source || authReferences.source.kind === "none")
      return { status: "not-attached" };
    host.updateDraft(clientId, profileId, {
      ...record.draft.sections,
      authReferences: { ...authReferences, source: { kind: "none" } },
    });
    return { status: "detached" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function setPluginConfigurationFollowSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
  sourceProfileId: string,
): ProfileDraftPluginConfigurationFollowResult {
  const check = checkFollowSource(
    host,
    clientId,
    profileId,
    sourceProfileId,
    "plugin configuration",
  );
  if (check.status !== "ready") return check;
  const { record } = check;

  const sections = {
    ...record.draft.sections,
    pluginConfiguration: {
      ...record.draft.sections.pluginConfiguration,
      source: {
        kind: "follow" as const,
        profileId: sourceProfileId,
        section: "pluginConfiguration" as const,
      },
    },
  };
  const candidate = host.makeDraft(sections);
  const resolved = host.resolve(profileId, candidate);
  if (resolved.draftError)
    return {
      status: "invalid",
      reason: resolved.draftError.startsWith("section inheritance cycle at ")
        ? "cycle"
        : "invalid-draft",
      error: resolved.draftError,
    };

  host.updateDraft(clientId, profileId, sections);
  return { status: "updated" };
}

export function freezeFollowedPluginConfiguration(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
): ProfileDraftPluginConfigurationFreezeResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;

  try {
    if (host.resolve(profileId, record.draft).draftError)
      return { status: "invalid", error: "profile draft is invalid" };

    const pluginConfiguration = record.draft.sections.pluginConfiguration;
    const source = pluginConfiguration?.source;
    if (source?.kind !== "follow") return { status: "not-followed" };
    if (source.section !== "pluginConfiguration")
      return { status: "invalid", error: "plugin configuration source uses another section" };

    host.editableDefinition(source.profileId);
    const followed = host.resolve(source.profileId);
    const sections = {
      ...record.draft.sections,
      pluginConfiguration: {
        ...pluginConfiguration,
        source: {
          kind: "snapshot" as const,
          section: snapshotSection(followed.sections[source.section]),
        },
      },
    };
    const candidate = host.makeDraft(sections);
    if (host.resolve(profileId, candidate).draftError)
      return { status: "invalid", error: "profile draft is invalid" };

    host.updateDraft(clientId, profileId, sections);
    return { status: "frozen" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function detachPluginConfigurationSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
): ProfileDraftPluginConfigurationDetachResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;

  try {
    const pluginConfiguration = record.draft.sections.pluginConfiguration;
    if (!pluginConfiguration?.source || pluginConfiguration.source.kind === "none")
      return { status: "not-attached" };
    host.updateDraft(clientId, profileId, {
      ...record.draft.sections,
      pluginConfiguration: { ...pluginConfiguration, source: { kind: "none" } },
    });
    return { status: "detached" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function checkFollowSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
  sourceProfileId: string,
  sectionName: string,
): FollowSourceCheck {
  host.checkId(clientId, "client");
  host.checkId(profileId, "profile");
  host.checkId(sourceProfileId, "profile");
  const record = host.draftRecord(clientId, profileId);
  if (!record)
    return {
      status: "invalid",
      reason: "invalid-draft",
      error: `client ${clientId} has no draft for ${profileId}`,
    };

  const changedProfileIds = host.changedRevisions(record.revisions);
  if (changedProfileIds.length > 0)
    return Object.freeze({
      status: "conflict",
      changedProfileIds: Object.freeze(changedProfileIds),
    });

  const source = host.profiles().get(sourceProfileId);
  if (source?.status !== "available") {
    const reason: Extract<FollowSourceCheck, { status: "invalid" }>["reason"] =
      source === undefined
        ? "missing-source"
        : source.status === "deleted"
          ? "deleted-source"
          : "unavailable-source";
    return {
      status: "invalid",
      reason,
      error: `${sectionName} source profile ${sourceProfileId} is ${source?.status ?? "missing"}`,
    };
  }
  if (source.definition.id !== sourceProfileId)
    return {
      status: "invalid",
      reason: "identity-mismatch",
      error: `profile identity mismatch for ${sourceProfileId}`,
    };

  return { status: "ready", record };
}

export function setSectionFollowSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
  sourceProfileId: string,
  section: ProfileSection,
): ProfileDraftInstructionsFollowResult {
  const check = checkFollowSource(host, clientId, profileId, sourceProfileId, section);
  if (check.status !== "ready") return check;
  const sections = {
    ...check.record.draft.sections,
    [section]: {
      ...check.record.draft.sections[section],
      source: { kind: "follow" as const, profileId: sourceProfileId, section },
    },
  } as ProfileDefinition["sections"];
  const candidate = host.makeDraft(sections);
  const resolved = host.resolve(profileId, candidate);
  if (resolved.draftError)
    return {
      status: "invalid",
      reason: resolved.draftError.startsWith("section inheritance cycle at ")
        ? "cycle"
        : "invalid-draft",
      error: resolved.draftError,
    };
  host.updateDraft(clientId, profileId, sections);
  return { status: "updated" };
}

export function freezeFollowedSection(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
  section: ProfileSection,
): ProfileDraftInstructionsFreezeResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;
  try {
    if (host.resolve(profileId, record.draft).draftError)
      return { status: "invalid", error: "profile draft is invalid" };
    const definition = record.draft.sections[section];
    const source = definition?.source;
    if (source?.kind !== "follow") return { status: "not-followed" };
    if (source.section !== section)
      return { status: "invalid", error: `${section} source uses another section` };

    host.editableDefinition(source.profileId);
    const followed = host.resolve(source.profileId);
    const sections = {
      ...record.draft.sections,
      [section]: {
        ...definition,
        source: {
          kind: "snapshot" as const,
          section: snapshotSection(followed.sections[section]),
        },
      },
    } as ProfileDefinition["sections"];
    const candidate = host.makeDraft(sections);
    if (host.resolve(profileId, candidate).draftError)
      return { status: "invalid", error: "profile draft is invalid" };
    host.updateDraft(clientId, profileId, sections);
    return { status: "frozen" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function detachSectionSource(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
  section: ProfileSection,
): ProfileDraftInstructionsDetachResult {
  const check = checkSourceMutation(host, clientId, profileId);
  if (check.status !== "ready") return check;
  const { record } = check;
  try {
    const definition = record.draft.sections[section];
    if (!definition?.source || definition.source.kind === "none") return { status: "not-attached" };
    const sections = {
      ...record.draft.sections,
      [section]: { ...definition, source: { kind: "none" as const } },
    } as ProfileDefinition["sections"];
    host.updateDraft(clientId, profileId, sections);
    return { status: "detached" };
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
}

export function checkSourceMutation(
  host: SectionSourceHost,
  clientId: string,
  profileId: string,
): SourceMutationCheck {
  host.checkId(clientId, "client");
  host.checkId(profileId, "profile");
  const record = host.draftRecord(clientId, profileId);
  if (!record)
    return { status: "invalid", error: `client ${clientId} has no draft for ${profileId}` };

  const changedProfileIds = host.changedRevisions(record.revisions);
  if (changedProfileIds.length > 0)
    return Object.freeze({
      status: "conflict",
      changedProfileIds: Object.freeze(changedProfileIds),
    });

  try {
    host.editableDefinition(profileId);
  } catch (error) {
    if (error instanceof TypeError) return { status: "invalid", error: error.message };
    throw error;
  }
  return { status: "ready", record };
}
