import { isDeepStrictEqual } from "node:util";
import { validateSidebarLayout } from "../appearance-settings.ts";
import {
  PROFILE_SECTIONS,
  type ProfileDefinition,
  type ProfileDraft,
  type ProfileEntry,
  type ResolutionInput,
  type ResolvedProfile,
} from "../resolve.ts";
import {
  type DraftRecord,
  type PrivateProfileDraftGuard,
  type PrivateProfileEditorState,
  type PrivateProfileGuardFailure,
  type PrivateSavedSidebarState,
  type ProfileRevision,
} from "./types.ts";
import { parsePrivateSavedSidebarRead } from "./saved-sidebar.ts";
import { frozenCopy } from "./snapshots.ts";

/** What the editor-state projections read from the catalog; the catalog supplies it so they stay free of its private state. */
export interface EditorStateHost {
  readonly profiles: () => ReadonlyMap<string, ProfileEntry>;
  readonly builtin: () => ResolutionInput["builtin"];
  readonly configured: () => ResolutionInput["configured"];
  readonly draftRecord: (clientId: string, profileId: string) => DraftRecord | undefined;
  readonly resolve: (
    profileId: string,
    draft: ProfileDraft | undefined,
    profiles: ReadonlyMap<string, ProfileEntry>,
    unavailableBindings?: "refuse" | "omit",
  ) => ResolvedProfile;
  readonly captureRevisions: (
    rootProfileId: string,
    rootSections: ProfileDefinition["sections"],
    previous?: ReadonlyMap<string, ProfileRevision>,
    profiles?: ReadonlyMap<string, ProfileEntry>,
    limit?: number,
  ) => ReadonlyMap<string, ProfileRevision>;
  readonly revisionList: (
    revisions: ReadonlyMap<string, ProfileRevision>,
  ) => readonly ProfileRevision[];
  readonly changedRevisions: (revisions: ReadonlyMap<string, ProfileRevision>) => string[];
}

export function readSavedSidebarFrom(
  host: EditorStateHost,
  profileId: string,
  profiles: ReadonlyMap<string, ProfileEntry>,
): PrivateSavedSidebarState {
  const entry = profiles.get(profileId);
  if (entry?.status !== "available")
    return { profileId, status: "unavailable", reason: `profile-${entry?.status ?? "missing"}` };
  if (entry.definition.id !== profileId)
    return { profileId, status: "invalid", reason: "invalid-saved-profile" };
  try {
    const revisions = host.revisionList(
      host.captureRevisions(profileId, entry.definition.sections, undefined, profiles, 32),
    );
    if (revisions.some((revision) => !["available", "deleted"].includes(revision.status)))
      return { profileId, status: "unavailable", reason: "dependency-unavailable" };
    const resolved = host.resolve(profileId, undefined, profiles);
    const checked = validateSidebarLayout(resolved.sections.appearance.values["sidebar"]);
    if (checked.status === "invalid") return { profileId, ...checked };
    const state: PrivateSavedSidebarState = {
      profileId,
      status: "ready",
      basis: {
        savedRevision: entry.definition.revision,
        builtinRevision: host.builtin().revision,
        configuredRevision: host.configured()?.revision ?? null,
        revisions,
      },
      value: checked.status === "valid" ? checked.value : null,
      localOverridePresent: Object.hasOwn(
        entry.definition.sections.appearance?.local ?? {},
        "sidebar",
      ),
      provenance: Object.fromEntries(
        Object.entries(resolved.sections.appearance.provenance).filter(
          ([path]) => path === "/sidebar" || path.startsWith("/sidebar/"),
        ),
      ),
      warnings: [
        ...new Set(
          resolved.warnings
            .filter((warning) => warning.section === "appearance")
            .map((warning) => warning.profileId),
        ),
      ].map((id) => ({ profileId: id, reason: "deleted-source" as const })),
    };
    const read = {
      producer: { epoch: "00000000-0000-4000-8000-000000000000", sequence: 0 },
      state,
    };
    return parsePrivateSavedSidebarRead(read, profileId)
      ? frozenCopy(state)
      : { profileId, status: "unavailable", reason: "projection-too-large" };
  } catch (error) {
    if (error instanceof RangeError)
      return { profileId, status: "unavailable", reason: "projection-too-large" };
    return {
      profileId,
      status: "invalid",
      reason:
        error instanceof TypeError &&
        (error.message === "invalid-sidebar" || error.message === "unsupported-sidebar-version")
          ? error.message
          : "invalid-saved-profile",
    };
  }
}

export function getEditorState(
  host: EditorStateHost,
  clientId: string,
  profileId: string,
): PrivateProfileEditorState | null {
  const entry = host.profiles().get(profileId);
  if (entry?.status !== "available") return null;
  const record = host.draftRecord(clientId, profileId);
  let sidebar: PrivateProfileEditorState["sidebar"];
  try {
    const resolved = host.resolve(profileId, record?.draft, host.profiles(), "omit");
    const checked = validateSidebarLayout(resolved.sections.appearance.values["sidebar"]);
    sidebar =
      checked.status === "invalid"
        ? checked
        : {
            status: "ready",
            value: checked.status === "valid" ? checked.value : null,
            localOverridePresent: Object.hasOwn(
              (record?.draft.sections ?? entry.definition.sections).appearance?.local ?? {},
              "sidebar",
            ),
            provenance: resolved.sections.appearance.provenance,
          };
  } catch (error) {
    if (
      !(error instanceof TypeError) ||
      !["invalid-sidebar", "unsupported-sidebar-version"].includes(error.message)
    )
      throw error;
    sidebar = {
      status: "invalid",
      reason:
        error instanceof Error && error.message === "unsupported-sidebar-version"
          ? "unsupported-sidebar-version"
          : "invalid-sidebar",
    };
  }
  return frozenCopy({
    profileId,
    savedRevision: entry.definition.revision,
    guard: record?.guard ?? null,
    changedSections: record
      ? PROFILE_SECTIONS.filter(
          (section) =>
            !isDeepStrictEqual(record.draft.sections[section], record.savedSections[section]),
        )
      : [],
    nameChanged: record !== undefined && record.draftName !== record.savedName,
    sidebar,
  });
}

export function checkDraftGuard(
  host: EditorStateHost,
  clientId: string,
  profileId: string,
  guard: PrivateProfileDraftGuard,
): { readonly status: "ready" } | PrivateProfileGuardFailure {
  let editorState: PrivateProfileEditorState | null = null;
  try {
    editorState = getEditorState(host, clientId, profileId);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  if (guard.profileId !== profileId)
    return { status: "invalid", reason: "invalid-input", editorState };
  const entry = host.profiles().get(profileId);
  if (entry?.status !== "available")
    return { status: "unavailable", reason: "profile-unavailable", editorState };
  const record = host.draftRecord(clientId, profileId);
  if (!record?.guard) return { status: "unavailable", reason: "draft-missing", editorState };
  let reason: Extract<PrivateProfileGuardFailure, { status: "conflict" }>["reason"] | undefined;
  if (guard.lifetime !== record.guard.lifetime) reason = "draft-replaced";
  else if (
    guard.baseRevision !== record.guard.baseRevision ||
    entry.definition.revision !== record.guard.baseRevision
  )
    reason = "saved-base-changed";
  else if (guard.revision !== record.guard.revision) reason = "draft-changed";
  else if (host.changedRevisions(record.revisions).length > 0) reason = "dependency-changed";
  if (reason) return { status: "conflict", reason, editorState };
  if (!editorState) return { status: "invalid", reason: "invalid-input", editorState };
  return { status: "ready" };
}
