import {
  assertPluginLayoutLayers,
  assertSidebarLayers,
  resolveDraftProfile,
  type ResolutionContext,
} from "./drafts/resolution.ts";
import { captureRevisions, changedRevisions, revisionList } from "./drafts/revisions.ts";
import {
  checkDraftGuard,
  getEditorState,
  readSavedSidebarFrom,
  type EditorStateHost,
} from "./drafts/editor-state.ts";
import * as sources from "./drafts/section-sources.ts";
import { randomUUID } from "node:crypto";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import { isDeepStrictEqual } from "node:util";
import { validateSidebarLayout } from "./appearance-settings.ts";
import {
  deleteProfileDefinition,
  PROFILE_SECTIONS,
  snapshotSection,
  type ProfileDefinition,
  type ProfileDraft,
  type ProfileEntry,
  type ProfileSection,
  type SectionSource,
  type ResolutionInput,
  type ResolvedProfile,
  type SectionDefinition,
} from "./resolve.ts";
import {
  type CatalogInput,
  type CatalogPersistence,
  type DraftRecord,
  type PrivateProfileDraftGuard,
  type PrivateProfileEditorState,
  type PrivateProfileGuardFailure,
  type PrivateSavedSidebarState,
  type ProfileAdmissionResult,
  type ProfileDraftAppearanceDetachResult,
  type ProfileDraftAppearanceFollowResult,
  type ProfileDraftAppearanceFreezeResult,
  type ProfileDraftAuthReferencesDetachResult,
  type ProfileDraftAuthReferencesFollowResult,
  type ProfileDraftAuthReferencesFreezeResult,
  type ProfileDraftCopyResult,
  type ProfileDraftCreateResult,
  type ProfileDraftInstructionsDetachResult,
  type ProfileDraftInstructionsFollowResult,
  type ProfileDraftInstructionsFreezeResult,
  type ProfileDraftNameResult,
  type ProfileDraftPluginConfigurationDetachResult,
  type ProfileDraftPluginConfigurationFollowResult,
  type ProfileDraftPluginConfigurationFreezeResult,
  type ProfileDraftSaveResult,
  type ProfileDraftSkillsDetachResult,
  type ProfileDraftSkillsFollowResult,
  type ProfileDraftSkillsFreezeResult,
  type ProfileRevision,
} from "./drafts/types.ts";
import { clone, compareIds, frozenCopy } from "./drafts/snapshots.ts";

/** In-memory profile drafts. Persistence and plugin effects belong to other boundaries. */
export class ProfileDraftCatalog {
  readonly #schemas: ResolutionInput["schemas"];
  readonly #builtin: ResolutionInput["builtin"];
  readonly #configured: ResolutionInput["configured"];
  #bindings: ResolutionInput["bindings"];
  readonly #persistence: CatalogPersistence | undefined;
  #profiles: Map<string, ProfileEntry>;
  readonly #drafts = new Map<string, Map<string, DraftRecord>>();
  readonly #issuedRevisions = new Set<string>();
  #revisionSerial = 0;
  #admissionRevision = 0;
  get #resolution(): ResolutionContext {
    return {
      schemas: this.#schemas,
      builtin: this.#builtin,
      bindings: this.#bindings,
      configured: this.#configured,
    };
  }
  readonly #editor: EditorStateHost = {
    profiles: () => this.#profiles,
    builtin: () => this.#builtin,
    configured: () => this.#configured,
    draftRecord: (clientId, profileId) => this.#draftRecord(clientId, profileId),
    resolve: (profileId, draft, profiles, unavailableBindings) =>
      this.#resolve(profileId, draft, profiles, unavailableBindings),
    captureRevisions: (rootProfileId, rootSections, previous, profiles, limit) =>
      this.#captureRevisions(rootProfileId, rootSections, previous, profiles, limit),
    revisionList: (revisions) => this.#revisionList(revisions),
    changedRevisions: (revisions) => this.#changedRevisions(revisions),
  };
  readonly #sources: sources.SectionSourceHost = {
    profiles: () => this.#profiles,
    checkId: (id, kind) => this.#checkId(id, kind),
    draftRecord: (clientId, profileId) => this.#draftRecord(clientId, profileId),
    changedRevisions: (revisions) => this.#changedRevisions(revisions),
    editableDefinition: (profileId) => this.#editableDefinition(profileId),
    resolve: (profileId, draft) => this.#resolve(profileId, draft),
    makeDraft: (sections) => this.#makeDraft(sections),
    updateDraft: (clientId, profileId, sections) => this.updateDraft(clientId, profileId, sections),
  };

  constructor(input: CatalogInput, persistence?: CatalogPersistence) {
    this.#schemas = clone(input.schemas);
    this.#builtin = frozenCopy(input.builtin);
    this.#configured = input.configured === undefined ? undefined : frozenCopy(input.configured);
    this.#persistence = persistence;
    this.#bindings = {
      credential: new Set(input.bindings.credential),
      model: new Set(input.bindings.model),
    };
    this.#profiles = new Map([...input.profiles].map(([id, entry]) => [id, frozenCopy(entry)]));
    for (const entry of this.#profiles.values()) {
      if (entry.status !== "available") continue;
      this.#issuedRevisions.add(entry.definition.revision);
      for (const section of Object.values(entry.definition.sections)) {
        const source = section?.source;
        if (source?.kind === "snapshot")
          for (const provenance of Object.values(source.section.provenance))
            this.#issuedRevisions.add(provenance.revision);
      }
    }
  }

  /** Changes whenever profile definitions or available bindings change; admission is a pure function of both. */
  get admissionRevision(): number {
    return this.#admissionRevision;
  }

  #setProfiles(profiles: Map<string, ProfileEntry>): void {
    this.#profiles = profiles;
    this.#admissionRevision += 1;
  }

  setAvailableBindings(bindings: ResolutionInput["bindings"]): void {
    this.#admissionRevision += 1;
    this.#bindings = {
      credential: new Set(bindings.credential),
      model: new Set(bindings.model),
    };
  }

  openDraft(clientId: string, profileId: string): ProfileDraft {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const existing = this.#draftRecord(clientId, profileId);
    if (existing) return existing.draft;
    const definition = this.#editableDefinition(profileId);
    // A binding that is not configured now must not lock the user out of repairing it.
    try {
      this.#resolve(profileId, undefined, this.#profiles, "omit");
    } catch (error) {
      if (
        !(error instanceof TypeError) ||
        !["invalid-sidebar", "unsupported-sidebar-version"].includes(error.message)
      )
        throw error;
    }
    const draft = this.#makeDraft(definition.sections);
    this.#setDraft(clientId, profileId, {
      draft,
      savedSections: definition.sections,
      draftName: definition.displayName,
      savedName: definition.displayName,
      revisions: this.#captureRevisions(profileId, draft.sections),
    });
    return draft;
  }

  getDraft(clientId: string, profileId: string): ProfileDraft | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    return this.#draftRecord(clientId, profileId)?.draft;
  }

  readSavedSidebar(profileId: string): PrivateSavedSidebarState {
    return this.readSavedSidebarFrom(profileId, this.#profiles);
  }

  listKnownSavedProfiles(): readonly ProfileDefinition[] {
    return Object.freeze(
      [...this.#profiles.values()]
        .filter(
          (entry): entry is Extract<ProfileEntry, { status: "available" }> =>
            entry.status === "available",
        )
        .map((entry) => entry.definition),
    );
  }

  protected readSavedSidebarFrom(
    profileId: string,
    profiles: ReadonlyMap<string, ProfileEntry>,
  ): PrivateSavedSidebarState {
    return readSavedSidebarFrom(this.#editor, profileId, profiles);
  }

  getDraftGuard(clientId: string, profileId: string): PrivateProfileDraftGuard | null {
    return this.#draftRecord(clientId, profileId)?.guard ?? null;
  }

  getEditorState(clientId: string, profileId: string): PrivateProfileEditorState | null {
    return getEditorState(this.#editor, clientId, profileId);
  }

  checkDraftGuard(
    clientId: string,
    profileId: string,
    guard: PrivateProfileDraftGuard,
  ): { readonly status: "ready" } | PrivateProfileGuardFailure {
    return checkDraftGuard(this.#editor, clientId, profileId, guard);
  }

  getDraftName(clientId: string, profileId: string): string | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const draftName = this.#draftRecord(clientId, profileId)?.draftName;
    if (draftName !== undefined) return draftName;
    const entry = this.#profiles.get(profileId);
    return entry?.status === "available" ? entry.definition.displayName : undefined;
  }

  updateDraftName(
    clientId: string,
    profileId: string,
    displayName: string,
  ): ProfileDraftNameResult {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    if (typeof displayName !== "string" || displayName.length === 0)
      return { status: "invalid", error: "profile name is required" };
    const record = this.#requiredDraft(clientId, profileId);
    this.#setDraft(clientId, profileId, { ...record, draftName: displayName });
    return { status: "updated" };
  }

  getAppearanceSourceKind(clientId: string, profileId: string): SectionSource["kind"] | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const draft = this.#draftRecord(clientId, profileId)?.draft;
    return draft ? (draft.sections.appearance?.source?.kind ?? "none") : undefined;
  }

  getAppearanceFollowSourceId(clientId: string, profileId: string): string | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const source = this.#draftRecord(clientId, profileId)?.draft.sections.appearance?.source;
    return source?.kind === "follow" ? source.profileId : undefined;
  }

  getAuthReferencesSourceKind(
    clientId: string,
    profileId: string,
  ): SectionSource["kind"] | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const draft = this.#draftRecord(clientId, profileId)?.draft;
    return draft ? (draft.sections.authReferences?.source?.kind ?? "none") : undefined;
  }

  getAuthReferencesFollowSourceId(clientId: string, profileId: string): string | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const source = this.#draftRecord(clientId, profileId)?.draft.sections.authReferences?.source;
    return source?.kind === "follow" ? source.profileId : undefined;
  }

  getPluginConfigurationSourceKind(
    clientId: string,
    profileId: string,
  ): SectionSource["kind"] | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const draft = this.#draftRecord(clientId, profileId)?.draft;
    return draft ? (draft.sections.pluginConfiguration?.source?.kind ?? "none") : undefined;
  }

  getPluginConfigurationFollowSourceId(clientId: string, profileId: string): string | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const source = this.#draftRecord(clientId, profileId)?.draft.sections.pluginConfiguration
      ?.source;
    return source?.kind === "follow" ? source.profileId : undefined;
  }

  getInstructionsSourceKind(
    clientId: string,
    profileId: string,
  ): SectionSource["kind"] | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const draft = this.#draftRecord(clientId, profileId)?.draft;
    return draft ? (draft.sections.instructions?.source?.kind ?? "none") : undefined;
  }

  getInstructionsFollowSourceId(clientId: string, profileId: string): string | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const source = this.#draftRecord(clientId, profileId)?.draft.sections.instructions?.source;
    return source?.kind === "follow" ? source.profileId : undefined;
  }

  getContextSourceKind(clientId: string, profileId: string): SectionSource["kind"] | undefined {
    return this.#effectiveSource(clientId, profileId, "context")?.kind;
  }

  getContextFollowSourceId(clientId: string, profileId: string): string | undefined {
    const source = this.#effectiveSource(clientId, profileId, "context");
    return source?.kind === "follow" ? source.profileId : undefined;
  }

  getSkillsSourceKind(clientId: string, profileId: string): SectionSource["kind"] | undefined {
    return this.#effectiveSource(clientId, profileId, "skills")?.kind;
  }

  getSkillsFollowSourceId(clientId: string, profileId: string): string | undefined {
    const source = this.#effectiveSource(clientId, profileId, "skills");
    return source?.kind === "follow" ? source.profileId : undefined;
  }

  /** Mirrors #resolve: a valid open draft replaces the saved sections; an invalid one resolves as saved. */
  #effectiveSource(
    clientId: string,
    profileId: string,
    section: "context" | "skills",
  ): SectionSource | undefined {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const draft = this.#draftRecord(clientId, profileId)?.draft;
    const entry = this.#profiles.get(profileId);
    const saved = entry?.status === "available" ? entry.definition.sections : undefined;
    const sections =
      draft && !(saved && this.#resolve(profileId, draft, this.#profiles, "omit").draftError)
        ? draft.sections
        : saved;
    return sections ? (sections[section]?.source ?? { kind: "none" }) : undefined;
  }

  setAppearanceFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftAppearanceFollowResult {
    return sources.setAppearanceFollowSource(this.#sources, clientId, profileId, sourceProfileId);
  }

  freezeFollowedAppearance(
    clientId: string,
    profileId: string,
  ): ProfileDraftAppearanceFreezeResult {
    return sources.freezeFollowedAppearance(this.#sources, clientId, profileId);
  }

  detachAppearanceSource(clientId: string, profileId: string): ProfileDraftAppearanceDetachResult {
    return sources.detachAppearanceSource(this.#sources, clientId, profileId);
  }

  setAuthReferencesFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftAuthReferencesFollowResult {
    return sources.setAuthReferencesFollowSource(
      this.#sources,
      clientId,
      profileId,
      sourceProfileId,
    );
  }

  freezeFollowedAuthReferences(
    clientId: string,
    profileId: string,
  ): ProfileDraftAuthReferencesFreezeResult {
    return sources.freezeFollowedAuthReferences(this.#sources, clientId, profileId);
  }

  detachAuthReferencesSource(
    clientId: string,
    profileId: string,
  ): ProfileDraftAuthReferencesDetachResult {
    return sources.detachAuthReferencesSource(this.#sources, clientId, profileId);
  }

  setPluginConfigurationFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftPluginConfigurationFollowResult {
    return sources.setPluginConfigurationFollowSource(
      this.#sources,
      clientId,
      profileId,
      sourceProfileId,
    );
  }

  freezeFollowedPluginConfiguration(
    clientId: string,
    profileId: string,
  ): ProfileDraftPluginConfigurationFreezeResult {
    return sources.freezeFollowedPluginConfiguration(this.#sources, clientId, profileId);
  }

  detachPluginConfigurationSource(
    clientId: string,
    profileId: string,
  ): ProfileDraftPluginConfigurationDetachResult {
    return sources.detachPluginConfigurationSource(this.#sources, clientId, profileId);
  }

  setInstructionsFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftInstructionsFollowResult {
    return sources.setSectionFollowSource(
      this.#sources,
      clientId,
      profileId,
      sourceProfileId,
      "instructions",
    );
  }

  setSkillsFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftSkillsFollowResult {
    return sources.setSectionFollowSource(
      this.#sources,
      clientId,
      profileId,
      sourceProfileId,
      "skills",
    );
  }

  freezeFollowedInstructions(
    clientId: string,
    profileId: string,
  ): ProfileDraftInstructionsFreezeResult {
    return sources.freezeFollowedSection(this.#sources, clientId, profileId, "instructions");
  }

  freezeFollowedSkills(clientId: string, profileId: string): ProfileDraftSkillsFreezeResult {
    return sources.freezeFollowedSection(this.#sources, clientId, profileId, "skills");
  }

  detachInstructionsSource(
    clientId: string,
    profileId: string,
  ): ProfileDraftInstructionsDetachResult {
    return sources.detachSectionSource(this.#sources, clientId, profileId, "instructions");
  }

  detachSkillsSource(clientId: string, profileId: string): ProfileDraftSkillsDetachResult {
    return sources.detachSectionSource(this.#sources, clientId, profileId, "skills");
  }

  setContextFollowSource(clientId: string, profileId: string, sourceProfileId: string) {
    return sources.setSectionFollowSource(
      this.#sources,
      clientId,
      profileId,
      sourceProfileId,
      "context",
    );
  }

  freezeFollowedContext(clientId: string, profileId: string) {
    return sources.freezeFollowedSection(this.#sources, clientId, profileId, "context");
  }

  detachContextSource(clientId: string, profileId: string) {
    return sources.detachSectionSource(this.#sources, clientId, profileId, "context");
  }

  /**
   * After the runtime itself saves a profile (e.g. plugin enablement from an approval),
   * move other clients' unedited drafts onto the new saved base so their next admission is
   * not refused as a conflict. Drafts with edits keep their explicit conflict, and an open
   * editor's guard is kept so it still reports that the saved base changed.
   */
  rebaseUnchangedDrafts(profileId: string): void {
    this.#checkId(profileId, "profile");
    for (const [clientId, records] of this.#drafts) {
      const record = records.get(profileId);
      if (record) this.#rebaseIfUnchanged(clientId, profileId, record);
    }
  }

  #rebaseIfUnchanged(clientId: string, profileId: string, record: DraftRecord): void {
    if (this.hasUnsavedChanges(clientId, profileId)) return;
    const definition = this.#editableDefinition(profileId);
    const draft = this.#makeDraft(definition.sections);
    this.#setDraft(clientId, profileId, {
      ...(record.guard ? { guard: record.guard } : {}),
      draft,
      savedSections: definition.sections,
      draftName: definition.displayName,
      savedName: definition.displayName,
      revisions: this.#captureRevisions(profileId, draft.sections),
    });
  }

  hasUnsavedChanges(clientId: string, profileId: string): boolean {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const record = this.#draftRecord(clientId, profileId);
    return (
      record !== undefined &&
      (record.draftName !== record.savedName ||
        !isDeepStrictEqual(record.draft.sections, record.savedSections))
    );
  }

  updateDraft(
    clientId: string,
    profileId: string,
    sections: ProfileDefinition["sections"],
  ): ProfileDraft {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const current = this.#requiredDraft(clientId, profileId);
    const previousSidebar = current.draft.sections.appearance?.local?.["sidebar"];
    const nextSidebar = sections.appearance?.local?.["sidebar"];
    if (!isDeepStrictEqual(previousSidebar, nextSidebar)) {
      const checked = validateSidebarLayout(nextSidebar);
      if (checked.status === "invalid") throw new TypeError(checked.reason);
    }
    if (!isDeepStrictEqual(current.draft.sections.appearance, sections.appearance))
      assertPluginLayoutLayers(sections.appearance);
    const draft = this.#makeDraft(this.#retainSources(profileId, current.draft.sections, sections));
    this.#assertSidebarLayers(profileId, draft.sections, this.#profiles);
    this.#setDraft(clientId, profileId, {
      draft,
      savedSections: current.savedSections,
      draftName: current.draftName,
      savedName: current.savedName,
      revisions: this.#captureRevisions(profileId, draft.sections, current.revisions),
    });
    return draft;
  }

  discardDraft(clientId: string, profileId: string): boolean {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const clientDrafts = this.#drafts.get(clientId);
    if (!clientDrafts?.delete(profileId)) return false;
    if (clientDrafts.size === 0) this.#drafts.delete(clientId);
    return true;
  }

  releaseClientDrafts(clientId: string): boolean {
    this.#checkId(clientId, "client");
    return this.#drafts.delete(clientId);
  }

  resolve(clientId: string, profileId: string): ResolvedProfile {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    return this.#resolve(
      profileId,
      this.#draftRecord(clientId, profileId)?.draft,
      this.#profiles,
      "omit",
    );
  }

  /** The profile as last saved, whatever drafts any client holds. */
  resolveSaved(profileId: string): ResolvedProfile {
    this.#checkId(profileId, "profile");
    return this.#resolve(profileId, undefined, this.#profiles, "omit");
  }

  /**
   * Admission for work that reads configuration (plugin commands, panels, settings): a draft with
   * no edits that a save elsewhere left behind follows that save, so the client is never refused
   * for good. A submission keeps `admit`, which reports the stale draft as a conflict.
   */
  admitFollowingSaved(clientId: string, profileId: string): ProfileAdmissionResult {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const record = this.#draftRecord(clientId, profileId);
    if (record && this.#changedRevisions(record.revisions).length > 0) {
      try {
        this.#rebaseIfUnchanged(clientId, profileId, record);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
    }
    return this.admit(clientId, profileId);
  }

  admit(clientId: string, profileId: string): ProfileAdmissionResult {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const record = this.#draftRecord(clientId, profileId);
    if (record) {
      const changedProfileIds = this.#changedRevisions(record.revisions);
      if (changedProfileIds.length > 0)
        return Object.freeze({
          status: "conflict",
          changedProfileIds: Object.freeze(changedProfileIds),
        });
    }
    try {
      const profile = this.#resolve(profileId, record?.draft);
      if (profile.draftError) return { status: "invalid", error: profile.draftError };
      const entry = this.#profiles.get(profileId);
      const root =
        record?.draft.sections ?? (entry?.status === "available" ? entry.definition.sections : {});
      const revisions = this.#revisionList(
        this.#captureRevisions(profileId, root, record?.revisions),
      );
      return Object.freeze({
        status: "admitted",
        snapshot: Object.freeze({ profile, revisions }),
      });
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  saveDraft(clientId: string, profileId: string): ProfileDraftSaveResult {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const record = this.#requiredDraft(clientId, profileId);
    const changedProfileIds = this.#changedRevisions(record.revisions);
    if (changedProfileIds.length > 0)
      return Object.freeze({
        status: "conflict",
        changedProfileIds: Object.freeze(changedProfileIds),
      });
    const current = this.#editableDefinition(profileId);
    const candidate = frozenCopy({
      id: current.id,
      displayName: record.draftName,
      revision: record.draft.revision,
      sections: record.draft.sections,
    });
    const profiles = new Map(this.#profiles);
    profiles.set(profileId, { status: "available", definition: candidate });
    try {
      this.#resolve(profileId, undefined, profiles);
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
    const saved = frozenCopy({ ...candidate, revision: this.#nextRevision("saved") });
    const persistedConflicts = this.#persistence?.save(saved, this.#revisionList(record.revisions));
    if (persistedConflicts && persistedConflicts.length > 0)
      return Object.freeze({
        status: "conflict",
        changedProfileIds: Object.freeze([...persistedConflicts].toSorted(compareIds)),
      });
    profiles.set(profileId, { status: "available", definition: saved });
    this.#setProfiles(profiles);
    this.discardDraft(clientId, profileId);
    return Object.freeze({ status: "saved", profile: saved });
  }

  /**
   * Save one value of the saved profile's `pluginConfiguration` and nothing else. Every open draft
   * of the profile takes the same value in both its saved and edited sides, so its other unsaved
   * edits stay unsaved and its later save does not conflict with this one.
   */
  saveLocalSetting(profileId: string, key: string, value: ControlValue): ProfileDraftSaveResult {
    this.#checkId(profileId, "profile");
    const withValue = (sections: ProfileDefinition["sections"]): ProfileDefinition["sections"] => {
      const section = sections.pluginConfiguration;
      return {
        ...sections,
        pluginConfiguration: { ...section, local: { ...section?.local, [key]: value } },
      };
    };
    const current = this.#editableDefinition(profileId);
    const candidate = frozenCopy({ ...current, sections: withValue(current.sections) });
    const profiles = new Map(this.#profiles);
    profiles.set(profileId, { status: "available", definition: candidate });
    try {
      this.#resolve(profileId, undefined, profiles);
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
    const saved = frozenCopy({ ...candidate, revision: this.#nextRevision("saved") });
    const persistedConflicts = this.#persistence?.save(
      saved,
      this.#revisionList(this.#captureRevisions(profileId, saved.sections)),
    );
    if (persistedConflicts && persistedConflicts.length > 0)
      return Object.freeze({
        status: "conflict",
        changedProfileIds: Object.freeze([...persistedConflicts].toSorted(compareIds)),
      });
    profiles.set(profileId, { status: "available", definition: saved });
    this.#setProfiles(profiles);
    for (const [clientId, records] of this.#drafts) {
      const record = records.get(profileId);
      if (!record) continue;
      const draft = this.#makeDraft(withValue(record.draft.sections));
      this.#setDraft(clientId, profileId, {
        ...record,
        draft,
        savedSections: saved.sections,
        savedName: saved.displayName,
        revisions: this.#captureRevisions(profileId, draft.sections),
      });
    }
    return Object.freeze({ status: "saved", profile: saved });
  }

  createProfile(
    profileId: string,
    displayName: string,
    sections: ProfileDefinition["sections"] = {},
  ): ProfileDraftCreateResult {
    this.#checkId(profileId, "profile");
    if (typeof displayName !== "string" || displayName.length === 0)
      return { status: "invalid", error: "profile name is required" };
    if (this.#profiles.has(profileId))
      return { status: "invalid", error: `profile identity ${profileId} has already been used` };

    let candidate: ProfileDefinition;
    const profiles = new Map(this.#profiles);
    try {
      assertPluginLayoutLayers(sections.appearance);
      for (const sidebar of [
        sections.appearance?.local?.["sidebar"],
        sections.appearance?.source?.kind === "snapshot"
          ? sections.appearance.source.section.values["sidebar"]
          : undefined,
      ]) {
        const checked = validateSidebarLayout(sidebar);
        if (checked.status === "invalid") throw new TypeError(checked.reason);
      }
      candidate = frozenCopy({ id: profileId, displayName, revision: "", sections });
      profiles.set(profileId, { status: "available", definition: candidate });
      this.#resolve(profileId, undefined, profiles);
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }

    const created = frozenCopy({ ...candidate, revision: this.#nextRevision("saved") });
    profiles.set(profileId, { status: "available", definition: created });
    const persistedConflicts = this.#persistence?.create(
      created,
      this.#revisionList(this.#captureRevisions(profileId, created.sections, undefined, profiles)),
    );
    if (persistedConflicts && persistedConflicts.length > 0)
      return {
        status: "invalid",
        error: `profile changed on disk: ${persistedConflicts.join(", ")}`,
      };
    this.#setProfiles(profiles);
    return Object.freeze({ status: "created", profile: created });
  }

  saveDraftAsCopy(
    clientId: string,
    sourceProfileId: string,
    copyProfileId: string,
    displayName: string,
  ): ProfileDraftCopyResult {
    this.#checkId(clientId, "client");
    this.#checkId(sourceProfileId, "profile");
    this.#checkId(copyProfileId, "profile");
    if (typeof displayName !== "string" || displayName.length === 0)
      return { status: "invalid", error: "profile name is required" };
    if (this.#profiles.has(copyProfileId))
      return {
        status: "invalid",
        error: `profile identity ${copyProfileId} has already been used`,
      };

    const record = this.#draftRecord(clientId, sourceProfileId);
    if (record) {
      const changedProfileIds = this.#changedRevisions(record.revisions);
      if (changedProfileIds.length > 0)
        return Object.freeze({
          status: "conflict",
          changedProfileIds: Object.freeze(changedProfileIds),
        });
    }

    let effective: ResolvedProfile;
    try {
      this.#editableDefinition(sourceProfileId);
      effective = this.#resolve(sourceProfileId, record?.draft);
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
    if (effective.draftError) return { status: "invalid", error: effective.draftError };

    const sections = Object.fromEntries(
      PROFILE_SECTIONS.map((section) => [
        section,
        { source: { kind: "snapshot", section: snapshotSection(effective.sections[section]) } },
      ]),
    ) as ProfileDefinition["sections"];
    const copied = frozenCopy({
      id: copyProfileId,
      displayName,
      revision: this.#nextRevision("saved"),
      sections,
    });
    const profiles = new Map(this.#profiles);
    profiles.set(copyProfileId, { status: "available", definition: copied });
    try {
      this.#resolve(copyProfileId, undefined, profiles);
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
    const sourceRevisions =
      record?.revisions ??
      this.#captureRevisions(sourceProfileId, this.#editableDefinition(sourceProfileId).sections);
    const persistedConflicts = this.#persistence?.create(
      copied,
      this.#revisionList(sourceRevisions),
    );
    if (persistedConflicts && persistedConflicts.length > 0)
      return {
        status: "invalid",
        error: `profile changed on disk: ${persistedConflicts.join(", ")}`,
      };
    this.#setProfiles(profiles);
    return Object.freeze({ status: "copied", profile: copied });
  }

  deleteProfile(profileId: string): void {
    this.#checkId(profileId, "profile");
    if (!this.#profiles.has(profileId)) throw new TypeError(`profile ${profileId} is missing`);
    if (this.#persistence && !this.#persistence.delete(profileId))
      throw new TypeError(`profile ${profileId} changed on disk`);
    this.#setProfiles(new Map(deleteProfileDefinition(this.#profiles, profileId)));
  }

  #resolve(
    profileId: string,
    draft?: ProfileDraft,
    profiles: ReadonlyMap<string, ProfileEntry> = this.#profiles,
    unavailableBindings: "refuse" | "omit" = "refuse",
  ): ResolvedProfile {
    return resolveDraftProfile(this.#resolution, profileId, draft, profiles, unavailableBindings);
  }

  #makeDraft(sections: ProfileDefinition["sections"]): ProfileDraft {
    return Object.freeze({
      revision: this.#nextRevision("draft"),
      sections: frozenCopy(sections),
    });
  }

  #assertSidebarLayers(
    profileId: string,
    sections: ProfileDefinition["sections"],
    profiles: ReadonlyMap<string, ProfileEntry>,
  ): void {
    return assertSidebarLayers(this.#resolution, profileId, sections, profiles);
  }

  #captureRevisions(
    rootProfileId: string,
    rootSections: ProfileDefinition["sections"],
    previous?: ReadonlyMap<string, ProfileRevision>,
    profiles: ReadonlyMap<string, ProfileEntry> = this.#profiles,
    limit = Number.POSITIVE_INFINITY,
  ): ReadonlyMap<string, ProfileRevision> {
    return captureRevisions(profiles, rootProfileId, rootSections, previous, limit);
  }

  #retainSources(
    profileId: string,
    previous: ProfileDefinition["sections"],
    updated: ProfileDefinition["sections"],
  ): ProfileDefinition["sections"] {
    const saved = this.#editableDefinition(profileId).sections;
    const sections = clone(updated) as Partial<Record<ProfileSection, SectionDefinition>>;
    for (const section of PROFILE_SECTIONS) {
      const current = sections[section];
      if (current?.source !== undefined) continue;
      const source = previous[section]?.source ?? saved[section]?.source;
      if (source !== undefined) sections[section] = { ...current, source };
    }
    return sections;
  }

  #revisionList(revisions: ReadonlyMap<string, ProfileRevision>): readonly ProfileRevision[] {
    return revisionList(revisions);
  }

  #changedRevisions(revisions: ReadonlyMap<string, ProfileRevision>): string[] {
    return changedRevisions(this.#profiles, revisions);
  }

  #editableDefinition(profileId: string): ProfileDefinition {
    const entry = this.#profiles.get(profileId);
    if (entry?.status !== "available")
      throw new TypeError(`profile ${profileId} is ${entry?.status ?? "missing"}`);
    if (entry.definition.id !== profileId)
      throw new TypeError(`profile identity mismatch for ${profileId}`);
    return entry.definition;
  }

  #draftRecord(clientId: string, profileId: string): DraftRecord | undefined {
    return this.#drafts.get(clientId)?.get(profileId);
  }

  #requiredDraft(clientId: string, profileId: string): DraftRecord {
    const draft = this.#draftRecord(clientId, profileId);
    if (!draft) throw new TypeError(`client ${clientId} has no draft for ${profileId}`);
    return draft;
  }

  #setDraft(clientId: string, profileId: string, draft: DraftRecord): void {
    let clientDrafts = this.#drafts.get(clientId);
    if (!clientDrafts) {
      clientDrafts = new Map();
      this.#drafts.set(clientId, clientDrafts);
    }
    const previous = clientDrafts.get(profileId);
    const baseRevision =
      previous?.guard?.baseRevision ?? this.#editableDefinition(profileId).revision;
    clientDrafts.set(profileId, {
      ...draft,
      guard: Object.freeze({
        profileId,
        lifetime: previous?.guard?.lifetime ?? randomUUID(),
        baseRevision,
        revision: randomUUID(),
      }),
    });
  }

  #nextRevision(kind: "draft" | "saved"): string {
    let revision: string;
    do {
      revision =
        kind === "saved" && this.#persistence
          ? `saved:${randomUUID()}`
          : `${kind}:${++this.#revisionSerial}`;
    } while (this.#issuedRevisions.has(revision));
    this.#issuedRevisions.add(revision);
    return revision;
  }

  #checkId(id: string, kind: "client" | "profile"): void {
    if (typeof id !== "string" || id.length === 0) throw new TypeError(`${kind} id is required`);
  }
}
