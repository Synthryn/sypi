import { type SidebarLayoutV1 } from "../appearance-settings.ts";
import {
  type ProfileDefinition,
  type ProfileDraft,
  type ProfileEntry,
  type ProfileSection,
  type FieldProvenance,
  type ResolutionInput,
  type ResolvedProfile,
} from "../resolve.ts";

export type CatalogInput = Omit<ResolutionInput, "profileId" | "draft">;

type RevisionStatus = ProfileEntry["status"] | "missing";

export interface PrivateProfileDraftGuard {
  readonly profileId: string;
  readonly lifetime: string;
  readonly baseRevision: string;
  readonly revision: string;
}

export interface PrivateProfileEditorState {
  readonly profileId: string;
  readonly savedRevision: string;
  readonly guard: PrivateProfileDraftGuard | null;
  readonly changedSections: readonly ProfileSection[];
  readonly nameChanged: boolean;
  readonly sidebar:
    | {
        readonly status: "ready";
        readonly value: SidebarLayoutV1 | null;
        readonly localOverridePresent: boolean;
        readonly provenance: Readonly<Record<string, FieldProvenance>>;
      }
    | {
        readonly status: "invalid";
        readonly reason: "invalid-sidebar" | "unsupported-sidebar-version";
      };
}

export type PrivateProfileGuardFailure =
  | {
      readonly status: "conflict";
      readonly reason:
        | "draft-replaced"
        | "draft-changed"
        | "saved-base-changed"
        | "dependency-changed";
      readonly editorState: PrivateProfileEditorState | null;
    }
  | {
      readonly status: "invalid";
      readonly reason: "invalid-input" | "invalid-sidebar" | "unsupported-sidebar-version";
      readonly editorState: PrivateProfileEditorState | null;
    }
  | {
      readonly status: "unavailable";
      readonly reason: "profile-unavailable" | "draft-missing";
      readonly editorState: PrivateProfileEditorState | null;
    };

export type GuardedReply<T> =
  | {
      readonly result: {
        readonly status: "updated" | "opened" | "saved" | "discarded";
        readonly editorState: PrivateProfileEditorState;
      };
      readonly view?: T;
    }
  | { readonly result: PrivateProfileGuardFailure };

export type ProfileRevision =
  | { readonly profileId: string; readonly status: "available"; readonly revision: string }
  | { readonly profileId: string; readonly status: Exclude<RevisionStatus, "available"> };

export type PrivateSavedSidebarState =
  | {
      readonly profileId: string;
      readonly status: "ready";
      readonly basis: {
        readonly savedRevision: string;
        readonly builtinRevision: string;
        readonly configuredRevision: string | null;
        readonly revisions: readonly ProfileRevision[];
      };
      readonly value: SidebarLayoutV1 | null;
      readonly localOverridePresent: boolean;
      readonly provenance: Readonly<Record<string, FieldProvenance>>;
      readonly warnings: readonly {
        readonly profileId: string;
        readonly reason: "deleted-source";
      }[];
    }
  | {
      readonly profileId: string;
      readonly status: "invalid";
      readonly reason: "invalid-sidebar" | "unsupported-sidebar-version" | "invalid-saved-profile";
    }
  | {
      readonly profileId: string;
      readonly status: "unavailable";
      readonly reason:
        | "profile-missing"
        | "profile-deleted"
        | "profile-corrupt"
        | "profile-unreadable"
        | "dependency-unavailable"
        | "runtime-unavailable"
        | "projection-too-large";
    };

export interface PrivateSavedSidebarRead {
  readonly producer: { readonly epoch: string; readonly sequence: number };
  readonly state: PrivateSavedSidebarState;
}

export interface ProfileAdmissionSnapshot {
  readonly profile: ResolvedProfile;
  readonly revisions: readonly ProfileRevision[];
}

export type ProfileAdmissionResult =
  | { readonly status: "admitted"; readonly snapshot: ProfileAdmissionSnapshot }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftSaveResult =
  | { readonly status: "saved"; readonly profile: ProfileDefinition }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftNameResult =
  | { readonly status: "updated" }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftCreateResult =
  | { readonly status: "created"; readonly profile: ProfileDefinition }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftCopyResult =
  | { readonly status: "copied"; readonly profile: ProfileDefinition }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftAppearanceFreezeResult =
  | { readonly status: "frozen" }
  | { readonly status: "not-followed" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftAppearanceDetachResult =
  | { readonly status: "detached" }
  | { readonly status: "not-attached" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftAppearanceFollowResult =
  | { readonly status: "updated" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | {
      readonly status: "invalid";
      readonly reason:
        | "missing-source"
        | "deleted-source"
        | "unavailable-source"
        | "identity-mismatch"
        | "cycle"
        | "invalid-draft";
      readonly error: string;
    };

export type ProfileDraftAuthReferencesFreezeResult =
  | { readonly status: "frozen" }
  | { readonly status: "not-followed" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftAuthReferencesDetachResult =
  | { readonly status: "detached" }
  | { readonly status: "not-attached" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftAuthReferencesFollowResult =
  | { readonly status: "updated" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | {
      readonly status: "invalid";
      readonly reason:
        | "missing-source"
        | "deleted-source"
        | "unavailable-source"
        | "identity-mismatch"
        | "cycle"
        | "invalid-draft";
      readonly error: string;
    };

export type ProfileDraftPluginConfigurationFreezeResult =
  | { readonly status: "frozen" }
  | { readonly status: "not-followed" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftPluginConfigurationDetachResult =
  | { readonly status: "detached" }
  | { readonly status: "not-attached" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftPluginConfigurationFollowResult =
  | { readonly status: "updated" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | {
      readonly status: "invalid";
      readonly reason:
        | "missing-source"
        | "deleted-source"
        | "unavailable-source"
        | "identity-mismatch"
        | "cycle"
        | "invalid-draft";
      readonly error: string;
    };

export type ProfileDraftInstructionsFreezeResult =
  | { readonly status: "frozen" }
  | { readonly status: "not-followed" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftInstructionsDetachResult =
  | { readonly status: "detached" }
  | { readonly status: "not-attached" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | { readonly status: "invalid"; readonly error: string };

export type ProfileDraftInstructionsFollowResult =
  | { readonly status: "updated" }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
  | {
      readonly status: "invalid";
      readonly reason:
        | "missing-source"
        | "deleted-source"
        | "unavailable-source"
        | "identity-mismatch"
        | "cycle"
        | "invalid-draft";
      readonly error: string;
    };

export type ProfileDraftSkillsFollowResult = ProfileDraftInstructionsFollowResult;

export type ProfileDraftSkillsFreezeResult = ProfileDraftInstructionsFreezeResult;

export type ProfileDraftSkillsDetachResult = ProfileDraftInstructionsDetachResult;

export interface DraftRecord {
  readonly guard?: PrivateProfileDraftGuard;
  readonly draft: ProfileDraft;
  readonly savedSections: ProfileDefinition["sections"];
  readonly draftName: string;
  readonly savedName: string;
  readonly revisions: ReadonlyMap<string, ProfileRevision>;
}

export type FollowSourceCheck =
  | { readonly status: "ready"; readonly record: DraftRecord }
  | {
      readonly status: "invalid";
      readonly reason:
        | "missing-source"
        | "deleted-source"
        | "unavailable-source"
        | "identity-mismatch"
        | "invalid-draft";
      readonly error: string;
    }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] };

export type SourceMutationCheck =
  | { readonly status: "ready"; readonly record: DraftRecord }
  | { readonly status: "invalid"; readonly error: string }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] };

export type CatalogPersistence = {
  create(profile: ProfileDefinition, revisions: readonly ProfileRevision[]): readonly string[];
  save(profile: ProfileDefinition, revisions: readonly ProfileRevision[]): readonly string[];
  delete(profileId: string): boolean;
};
