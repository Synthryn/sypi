import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  normalizeSidebarRailWidths,
  validateSidebarLayout,
  type SidebarLayoutV1,
} from "./appearance-settings.ts";
import { isPluginSlotSelections } from "../../../protocol/src/plugin-customization-contract.ts";

import {
  deleteProfileDefinition,
  PROFILE_SECTIONS,
  resolveProfile,
  snapshotSection,
  type ProfileDefinition,
  type ProfileDraft,
  type ProfileEntry,
  type ProfileSection,
  type SectionSource,
  type FieldProvenance,
  type ResolutionInput,
  type ResolvedProfile,
  type ResolvedSection,
  type SectionDefinition,
} from "./resolve.ts";

type CatalogInput = Omit<ResolutionInput, "profileId" | "draft">;
type RevisionStatus = ProfileEntry["status"] | "missing";

function assertSidebarLayer(value: unknown): void {
  const result = validateSidebarLayout(normalizeSidebarRailWidths(value));
  if (result.status === "invalid") throw new TypeError(result.reason);
}

function assertPluginLayoutLayers(appearance: SectionDefinition | undefined): void {
  for (const value of [
    appearance?.local?.["hostLayout"],
    appearance?.source?.kind === "snapshot"
      ? appearance.source.section.values["hostLayout"]
      : undefined,
  ]) {
    if (value !== undefined && !isPluginSlotSelections(value))
      throw new TypeError("invalid plugin layout");
  }
}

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

export function parsePrivateProfileDraftGuard(
  value: unknown,
): PrivateProfileDraftGuard | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).length !== 4) return undefined;
  for (const key of ["profileId", "lifetime", "baseRevision", "revision"]) {
    const field = raw[key];
    if (
      typeof field !== "string" ||
      field.length === 0 ||
      field.length > 256 ||
      field.includes("\0")
    )
      return undefined;
  }
  return raw as unknown as PrivateProfileDraftGuard;
}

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

function savedText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes("\0") &&
    !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value) &&
    Buffer.byteLength(value, "utf8") <= 1024
  );
}

function savedObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function parseSavedSidebarProducer(
  value: unknown,
): PrivateSavedSidebarRead["producer"] | undefined {
  if (
    !savedObject(value, ["epoch", "sequence"]) ||
    typeof value["epoch"] !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value["epoch"]) ||
    !Number.isSafeInteger(value["sequence"]) ||
    (value["sequence"] as number) < 0
  )
    return undefined;
  return value as unknown as PrivateSavedSidebarRead["producer"];
}

export function parsePrivateSavedSidebarRead(
  value: unknown,
  profileId: string,
): PrivateSavedSidebarRead | undefined {
  if (
    !savedObject(value, ["producer", "state"]) ||
    !parseSavedSidebarProducer(value["producer"]) ||
    Buffer.byteLength(JSON.stringify(value), "utf8") > 16_384
  )
    return undefined;
  const state = value["state"];
  if (
    !savedObject(state, ["profileId", "status", "reason"]) &&
    !savedObject(state, [
      "profileId",
      "status",
      "basis",
      "value",
      "localOverridePresent",
      "provenance",
      "warnings",
    ])
  )
    return undefined;
  if (!savedText(state["profileId"]) || state["profileId"] !== profileId) return undefined;
  if (state["status"] !== "ready") {
    if (!savedObject(state, ["profileId", "status", "reason"])) return undefined;
    const reasons =
      state["status"] === "invalid"
        ? ["invalid-sidebar", "unsupported-sidebar-version", "invalid-saved-profile"]
        : state["status"] === "unavailable"
          ? [
              "profile-missing",
              "profile-deleted",
              "profile-corrupt",
              "profile-unreadable",
              "dependency-unavailable",
              "runtime-unavailable",
              "projection-too-large",
            ]
          : [];
    return reasons.includes(state["reason"] as string)
      ? (value as unknown as PrivateSavedSidebarRead)
      : undefined;
  }
  const basis = state["basis"];
  if (
    !savedObject(basis, ["savedRevision", "builtinRevision", "configuredRevision", "revisions"]) ||
    !savedText(basis["savedRevision"]) ||
    !savedText(basis["builtinRevision"]) ||
    (basis["configuredRevision"] !== null && !savedText(basis["configuredRevision"])) ||
    !Array.isArray(basis["revisions"]) ||
    basis["revisions"].length > 32 ||
    typeof state["localOverridePresent"] !== "boolean"
  )
    return undefined;
  let previous: string | undefined;
  let root = false;
  for (const entry of basis["revisions"] as unknown[]) {
    if (
      !savedObject(entry, ["profileId", "status", "revision"]) &&
      !savedObject(entry, ["profileId", "status"])
    )
      return undefined;
    const id = entry["profileId"];
    if (!savedText(id) || (previous !== undefined && previous >= id)) return undefined;
    previous = id;
    if (entry["status"] === "available") {
      if (!savedObject(entry, ["profileId", "status", "revision"]) || !savedText(entry["revision"]))
        return undefined;
      if (id === profileId) root = entry["revision"] === basis["savedRevision"];
    } else if (!savedObject(entry, ["profileId", "status"]) || entry["status"] !== "deleted")
      return undefined;
  }
  if (!root) return undefined;
  const layout = validateSidebarLayout(state["value"] === null ? undefined : state["value"]);
  if (layout.status === "invalid" || (state["value"] !== null && layout.status !== "valid"))
    return undefined;
  const provenance = state["provenance"];
  if (
    provenance === null ||
    typeof provenance !== "object" ||
    Array.isArray(provenance) ||
    Object.keys(provenance).length > 10
  )
    return undefined;
  for (const [pointer, source] of Object.entries(provenance)) {
    if (
      ![
        "/sidebar",
        "/sidebar/version",
        "/sidebar/modules",
        "/sidebar/rails",
        "/sidebar/rails/left",
        "/sidebar/rails/right",
        "/sidebar/rails/left/width",
        "/sidebar/rails/left/collapsed",
        "/sidebar/rails/right/width",
        "/sidebar/rails/right/collapsed",
      ].includes(pointer) ||
      !savedObject(source, ["kind", "profileId", "revision", "state"]) ||
      !["builtin", "configured", "saved"].includes(source["kind"] as string) ||
      (source["profileId"] !== null && !savedText(source["profileId"])) ||
      !savedText(source["revision"]) ||
      !["value", "removed"].includes(source["state"] as string)
    )
      return undefined;
  }
  if (!Array.isArray(state["warnings"]) || state["warnings"].length > 32) return undefined;
  const warnings = new Set<string>();
  for (const warning of state["warnings"] as unknown[]) {
    if (
      !savedObject(warning, ["profileId", "reason"]) ||
      !savedText(warning["profileId"]) ||
      warning["reason"] !== "deleted-source" ||
      warnings.has(warning["profileId"]) ||
      !(basis["revisions"] as ProfileRevision[]).some(
        (entry) => entry.profileId === warning["profileId"] && entry.status === "deleted",
      )
    )
      return undefined;
    warnings.add(warning["profileId"]);
  }
  return value as unknown as PrivateSavedSidebarRead;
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

interface DraftRecord {
  readonly guard?: PrivateProfileDraftGuard;
  readonly draft: ProfileDraft;
  readonly savedSections: ProfileDefinition["sections"];
  readonly draftName: string;
  readonly savedName: string;
  readonly revisions: ReadonlyMap<string, ProfileRevision>;
}

type FollowSourceCheck =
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

type SourceMutationCheck =
  | { readonly status: "ready"; readonly record: DraftRecord }
  | { readonly status: "invalid"; readonly error: string }
  | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] };

type CatalogPersistence = {
  create(profile: ProfileDefinition, revisions: readonly ProfileRevision[]): readonly string[];
  save(profile: ProfileDefinition, revisions: readonly ProfileRevision[]): readonly string[];
  delete(profileId: string): boolean;
};

function clone<T>(value: T, active = new Set<object>()): T {
  if (Array.isArray(value)) {
    if (active.has(value)) throw new TypeError("cyclic profile data");
    active.add(value);
    const result = value.map((item: unknown) => clone(item, active));
    active.delete(value);
    return result as T;
  }
  if (value === null || typeof value !== "object") return value;
  if (active.has(value)) throw new TypeError("cyclic profile data");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("profile data must use plain objects");
  active.add(value);
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, item] of Object.entries(value)) result[key] = clone(item, active);
  active.delete(value);
  return result as T;
}

function freeze<T>(value: T, seen = new Set<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) freeze(child, seen);
  return Object.freeze(value);
}

function frozenCopy<T>(value: T): T {
  return freeze(clone(value));
}

function sameRevision(left: ProfileRevision, right: ProfileRevision): boolean {
  if (left.status !== right.status) return false;
  return (
    left.status !== "available" ||
    (right.status === "available" && left.revision === right.revision)
  );
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function markDraftProvenance(
  profile: ResolvedProfile,
  profileId: string,
  revision: string,
): ResolvedProfile {
  let changed = false;
  const sections = Object.fromEntries(
    Object.entries(profile.sections).map(([section, resolved]) => {
      const provenance: Record<string, FieldProvenance> = Object.create(null);
      let sectionChanged = false;
      for (const [path, source] of Object.entries(resolved.provenance)) {
        const draftSource: FieldProvenance =
          source.kind === "saved" && source.profileId === profileId && source.revision === revision
            ? Object.freeze({ ...source, kind: "draft" })
            : source;
        sectionChanged ||= draftSource !== source;
        provenance[path] = draftSource;
      }
      if (!sectionChanged) return [section, resolved] as const;
      changed = true;
      return [
        section,
        Object.freeze({
          values: resolved.values,
          provenance: Object.freeze(provenance),
        }) satisfies ResolvedSection,
      ] as const;
    }),
  ) as ResolvedProfile["sections"];
  return changed ? Object.freeze({ ...profile, sections: Object.freeze(sections) }) : profile;
}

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

  setAvailableBindings(bindings: ResolutionInput["bindings"]): void {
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
    const entry = profiles.get(profileId);
    if (entry?.status !== "available")
      return { profileId, status: "unavailable", reason: `profile-${entry?.status ?? "missing"}` };
    if (entry.definition.id !== profileId)
      return { profileId, status: "invalid", reason: "invalid-saved-profile" };
    try {
      const revisions = this.#revisionList(
        this.#captureRevisions(profileId, entry.definition.sections, undefined, profiles, 32),
      );
      if (revisions.some((revision) => !["available", "deleted"].includes(revision.status)))
        return { profileId, status: "unavailable", reason: "dependency-unavailable" };
      const resolved = this.#resolve(profileId, undefined, profiles);
      const checked = validateSidebarLayout(resolved.sections.appearance.values["sidebar"]);
      if (checked.status === "invalid") return { profileId, ...checked };
      const state: PrivateSavedSidebarState = {
        profileId,
        status: "ready",
        basis: {
          savedRevision: entry.definition.revision,
          builtinRevision: this.#builtin.revision,
          configuredRevision: this.#configured?.revision ?? null,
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

  getDraftGuard(clientId: string, profileId: string): PrivateProfileDraftGuard | null {
    return this.#draftRecord(clientId, profileId)?.guard ?? null;
  }

  getEditorState(clientId: string, profileId: string): PrivateProfileEditorState | null {
    const entry = this.#profiles.get(profileId);
    if (entry?.status !== "available") return null;
    const record = this.#draftRecord(clientId, profileId);
    let sidebar: PrivateProfileEditorState["sidebar"];
    try {
      const resolved = this.#resolve(profileId, record?.draft, this.#profiles, "omit");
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

  checkDraftGuard(
    clientId: string,
    profileId: string,
    guard: PrivateProfileDraftGuard,
  ): { readonly status: "ready" } | PrivateProfileGuardFailure {
    let editorState: PrivateProfileEditorState | null = null;
    try {
      editorState = this.getEditorState(clientId, profileId);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    if (guard.profileId !== profileId)
      return { status: "invalid", reason: "invalid-input", editorState };
    const entry = this.#profiles.get(profileId);
    if (entry?.status !== "available")
      return { status: "unavailable", reason: "profile-unavailable", editorState };
    const record = this.#draftRecord(clientId, profileId);
    if (!record?.guard) return { status: "unavailable", reason: "draft-missing", editorState };
    let reason: Extract<PrivateProfileGuardFailure, { status: "conflict" }>["reason"] | undefined;
    if (guard.lifetime !== record.guard.lifetime) reason = "draft-replaced";
    else if (
      guard.baseRevision !== record.guard.baseRevision ||
      entry.definition.revision !== record.guard.baseRevision
    )
      reason = "saved-base-changed";
    else if (guard.revision !== record.guard.revision) reason = "draft-changed";
    else if (this.#changedRevisions(record.revisions).length > 0) reason = "dependency-changed";
    if (reason) return { status: "conflict", reason, editorState };
    if (!editorState) return { status: "invalid", reason: "invalid-input", editorState };
    return { status: "ready" };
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
    const check = this.#checkFollowSource(clientId, profileId, sourceProfileId, "appearance");
    if (check.status !== "ready") return check;
    const { record } = check;

    try {
      const draft = this.updateDraft(clientId, profileId, {
        ...record.draft.sections,
        appearance: {
          ...record.draft.sections.appearance,
          source: { kind: "follow", profileId: sourceProfileId, section: "appearance" },
        },
      });
      const resolved = this.#resolve(profileId, draft);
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

  freezeFollowedAppearance(
    clientId: string,
    profileId: string,
  ): ProfileDraftAppearanceFreezeResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;

    try {
      if (this.#resolve(profileId, record.draft).draftError)
        return { status: "invalid", error: "profile draft is invalid" };

      const appearance = record.draft.sections.appearance;
      const source = appearance?.source;
      if (source?.kind !== "follow") return { status: "not-followed" };

      this.#editableDefinition(source.profileId);
      const followed = this.#resolve(source.profileId);
      this.updateDraft(clientId, profileId, {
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

  detachAppearanceSource(clientId: string, profileId: string): ProfileDraftAppearanceDetachResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;

    try {
      const appearance = record.draft.sections.appearance;
      if (!appearance?.source || appearance.source.kind === "none")
        return { status: "not-attached" };
      this.updateDraft(clientId, profileId, {
        ...record.draft.sections,
        appearance: { ...appearance, source: { kind: "none" } },
      });
      return { status: "detached" };
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  setAuthReferencesFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftAuthReferencesFollowResult {
    const check = this.#checkFollowSource(clientId, profileId, sourceProfileId, "auth reference");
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
    const candidate = this.#makeDraft(sections);
    const resolved = this.#resolve(profileId, candidate);
    if (resolved.draftError)
      return {
        status: "invalid",
        reason: resolved.draftError.startsWith("section inheritance cycle at ")
          ? "cycle"
          : "invalid-draft",
        error: resolved.draftError,
      };

    this.updateDraft(clientId, profileId, sections);
    return { status: "updated" };
  }

  freezeFollowedAuthReferences(
    clientId: string,
    profileId: string,
  ): ProfileDraftAuthReferencesFreezeResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;

    try {
      if (this.#resolve(profileId, record.draft).draftError)
        return { status: "invalid", error: "profile draft is invalid" };

      const authReferences = record.draft.sections.authReferences;
      const source = authReferences?.source;
      if (source?.kind !== "follow") return { status: "not-followed" };

      this.#editableDefinition(source.profileId);
      const followed = this.#resolve(source.profileId);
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
      const candidate = this.#makeDraft(sections);
      if (this.#resolve(profileId, candidate).draftError)
        return { status: "invalid", error: "profile draft is invalid" };

      this.updateDraft(clientId, profileId, sections);
      return { status: "frozen" };
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  detachAuthReferencesSource(
    clientId: string,
    profileId: string,
  ): ProfileDraftAuthReferencesDetachResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;

    try {
      const authReferences = record.draft.sections.authReferences;
      if (!authReferences?.source || authReferences.source.kind === "none")
        return { status: "not-attached" };
      this.updateDraft(clientId, profileId, {
        ...record.draft.sections,
        authReferences: { ...authReferences, source: { kind: "none" } },
      });
      return { status: "detached" };
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  setPluginConfigurationFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftPluginConfigurationFollowResult {
    const check = this.#checkFollowSource(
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
    const candidate = this.#makeDraft(sections);
    const resolved = this.#resolve(profileId, candidate);
    if (resolved.draftError)
      return {
        status: "invalid",
        reason: resolved.draftError.startsWith("section inheritance cycle at ")
          ? "cycle"
          : "invalid-draft",
        error: resolved.draftError,
      };

    this.updateDraft(clientId, profileId, sections);
    return { status: "updated" };
  }

  freezeFollowedPluginConfiguration(
    clientId: string,
    profileId: string,
  ): ProfileDraftPluginConfigurationFreezeResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;

    try {
      if (this.#resolve(profileId, record.draft).draftError)
        return { status: "invalid", error: "profile draft is invalid" };

      const pluginConfiguration = record.draft.sections.pluginConfiguration;
      const source = pluginConfiguration?.source;
      if (source?.kind !== "follow") return { status: "not-followed" };
      if (source.section !== "pluginConfiguration")
        return { status: "invalid", error: "plugin configuration source uses another section" };

      this.#editableDefinition(source.profileId);
      const followed = this.#resolve(source.profileId);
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
      const candidate = this.#makeDraft(sections);
      if (this.#resolve(profileId, candidate).draftError)
        return { status: "invalid", error: "profile draft is invalid" };

      this.updateDraft(clientId, profileId, sections);
      return { status: "frozen" };
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  detachPluginConfigurationSource(
    clientId: string,
    profileId: string,
  ): ProfileDraftPluginConfigurationDetachResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;

    try {
      const pluginConfiguration = record.draft.sections.pluginConfiguration;
      if (!pluginConfiguration?.source || pluginConfiguration.source.kind === "none")
        return { status: "not-attached" };
      this.updateDraft(clientId, profileId, {
        ...record.draft.sections,
        pluginConfiguration: { ...pluginConfiguration, source: { kind: "none" } },
      });
      return { status: "detached" };
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  setInstructionsFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftInstructionsFollowResult {
    return this.#setSectionFollowSource(clientId, profileId, sourceProfileId, "instructions");
  }

  setSkillsFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftSkillsFollowResult {
    return this.#setSectionFollowSource(clientId, profileId, sourceProfileId, "skills");
  }

  freezeFollowedInstructions(
    clientId: string,
    profileId: string,
  ): ProfileDraftInstructionsFreezeResult {
    return this.#freezeFollowedSection(clientId, profileId, "instructions");
  }

  freezeFollowedSkills(clientId: string, profileId: string): ProfileDraftSkillsFreezeResult {
    return this.#freezeFollowedSection(clientId, profileId, "skills");
  }

  detachInstructionsSource(
    clientId: string,
    profileId: string,
  ): ProfileDraftInstructionsDetachResult {
    return this.#detachSectionSource(clientId, profileId, "instructions");
  }

  detachSkillsSource(clientId: string, profileId: string): ProfileDraftSkillsDetachResult {
    return this.#detachSectionSource(clientId, profileId, "skills");
  }

  setContextFollowSource(clientId: string, profileId: string, sourceProfileId: string) {
    return this.#setSectionFollowSource(clientId, profileId, sourceProfileId, "context");
  }

  freezeFollowedContext(clientId: string, profileId: string) {
    return this.#freezeFollowedSection(clientId, profileId, "context");
  }

  detachContextSource(clientId: string, profileId: string) {
    return this.#detachSectionSource(clientId, profileId, "context");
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
    this.#profiles = profiles;
    this.discardDraft(clientId, profileId);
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
    this.#profiles = profiles;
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
    this.#profiles = profiles;
    return Object.freeze({ status: "copied", profile: copied });
  }

  deleteProfile(profileId: string): void {
    this.#checkId(profileId, "profile");
    if (!this.#profiles.has(profileId)) throw new TypeError(`profile ${profileId} is missing`);
    if (this.#persistence && !this.#persistence.delete(profileId))
      throw new TypeError(`profile ${profileId} changed on disk`);
    this.#profiles = new Map(deleteProfileDefinition(this.#profiles, profileId));
  }

  #checkFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
    sectionName: string,
  ): FollowSourceCheck {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    this.#checkId(sourceProfileId, "profile");
    const record = this.#draftRecord(clientId, profileId);
    if (!record)
      return {
        status: "invalid",
        reason: "invalid-draft",
        error: `client ${clientId} has no draft for ${profileId}`,
      };

    const changedProfileIds = this.#changedRevisions(record.revisions);
    if (changedProfileIds.length > 0)
      return Object.freeze({
        status: "conflict",
        changedProfileIds: Object.freeze(changedProfileIds),
      });

    const source = this.#profiles.get(sourceProfileId);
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

  #setSectionFollowSource(
    clientId: string,
    profileId: string,
    sourceProfileId: string,
    section: ProfileSection,
  ): ProfileDraftInstructionsFollowResult {
    const check = this.#checkFollowSource(clientId, profileId, sourceProfileId, section);
    if (check.status !== "ready") return check;
    const sections = {
      ...check.record.draft.sections,
      [section]: {
        ...check.record.draft.sections[section],
        source: { kind: "follow" as const, profileId: sourceProfileId, section },
      },
    } as ProfileDefinition["sections"];
    const candidate = this.#makeDraft(sections);
    const resolved = this.#resolve(profileId, candidate);
    if (resolved.draftError)
      return {
        status: "invalid",
        reason: resolved.draftError.startsWith("section inheritance cycle at ")
          ? "cycle"
          : "invalid-draft",
        error: resolved.draftError,
      };
    this.updateDraft(clientId, profileId, sections);
    return { status: "updated" };
  }

  #freezeFollowedSection(
    clientId: string,
    profileId: string,
    section: ProfileSection,
  ): ProfileDraftInstructionsFreezeResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;
    try {
      if (this.#resolve(profileId, record.draft).draftError)
        return { status: "invalid", error: "profile draft is invalid" };
      const definition = record.draft.sections[section];
      const source = definition?.source;
      if (source?.kind !== "follow") return { status: "not-followed" };
      if (source.section !== section)
        return { status: "invalid", error: `${section} source uses another section` };

      this.#editableDefinition(source.profileId);
      const followed = this.#resolve(source.profileId);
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
      const candidate = this.#makeDraft(sections);
      if (this.#resolve(profileId, candidate).draftError)
        return { status: "invalid", error: "profile draft is invalid" };
      this.updateDraft(clientId, profileId, sections);
      return { status: "frozen" };
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  #detachSectionSource(
    clientId: string,
    profileId: string,
    section: ProfileSection,
  ): ProfileDraftInstructionsDetachResult {
    const check = this.#checkSourceMutation(clientId, profileId);
    if (check.status !== "ready") return check;
    const { record } = check;
    try {
      const definition = record.draft.sections[section];
      if (!definition?.source || definition.source.kind === "none")
        return { status: "not-attached" };
      const sections = {
        ...record.draft.sections,
        [section]: { ...definition, source: { kind: "none" as const } },
      } as ProfileDefinition["sections"];
      this.updateDraft(clientId, profileId, sections);
      return { status: "detached" };
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
  }

  #checkSourceMutation(clientId: string, profileId: string): SourceMutationCheck {
    this.#checkId(clientId, "client");
    this.#checkId(profileId, "profile");
    const record = this.#draftRecord(clientId, profileId);
    if (!record)
      return { status: "invalid", error: `client ${clientId} has no draft for ${profileId}` };

    const changedProfileIds = this.#changedRevisions(record.revisions);
    if (changedProfileIds.length > 0)
      return Object.freeze({
        status: "conflict",
        changedProfileIds: Object.freeze(changedProfileIds),
      });

    try {
      this.#editableDefinition(profileId);
    } catch (error) {
      if (error instanceof TypeError) return { status: "invalid", error: error.message };
      throw error;
    }
    return { status: "ready", record };
  }

  #resolve(
    profileId: string,
    draft?: ProfileDraft,
    profiles: ReadonlyMap<string, ProfileEntry> = this.#profiles,
    unavailableBindings: "refuse" | "omit" = "refuse",
  ): ResolvedProfile {
    const entryForSidebar = profiles.get(profileId);
    if (entryForSidebar?.status === "available") {
      this.#assertSidebarLayers(
        profileId,
        draft?.sections ?? entryForSidebar.definition.sections,
        profiles,
      );
    }
    const input: Omit<ResolutionInput, "draft"> = {
      profileId,
      profiles,
      schemas: this.#schemas,
      builtin: this.#builtin,
      bindings: this.#bindings,
      unavailableBindings,
      ...(this.#configured === undefined ? {} : { configured: this.#configured }),
    };
    if (!draft) {
      const resolved = resolveProfile(input);
      const checked = validateSidebarLayout(resolved.sections.appearance.values["sidebar"]);
      if (checked.status === "invalid") throw new TypeError(checked.reason);
      return resolved;
    }
    const entry = profiles.get(profileId);
    if (entry?.status !== "available") return resolveProfile({ ...input, draft });

    const candidate = frozenCopy({
      ...entry.definition,
      revision: draft.revision,
      sections: draft.sections,
    });
    const candidateProfiles = new Map(profiles);
    candidateProfiles.set(profileId, { status: "available", definition: candidate });
    try {
      // Draft edits must name configured bindings; only the saved fallback may omit them.
      const resolved = resolveProfile({
        ...input,
        profiles: candidateProfiles,
        unavailableBindings: "refuse",
      });
      const checked = validateSidebarLayout(resolved.sections.appearance.values["sidebar"]);
      if (checked.status === "invalid") throw new TypeError(checked.reason);
      return markDraftProvenance(resolved, profileId, draft.revision);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      const saved = resolveProfile(input);
      return Object.freeze({ ...saved, draftError: error.message });
    }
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
    assertSidebarLayer(this.#builtin.sections.appearance["sidebar"]);
    assertSidebarLayer(this.#configured?.sections.appearance?.["sidebar"]);
    const visited = new Set<string>();
    const visit = (id: string, current: ProfileDefinition["sections"]): void => {
      if (visited.has(id)) return;
      visited.add(id);
      const appearance = current.appearance;
      assertSidebarLayer(appearance?.local?.["sidebar"]);
      if (appearance?.source?.kind === "snapshot")
        assertSidebarLayer(appearance.source.section.values["sidebar"]);
      if (appearance?.source?.kind === "follow") {
        const source = profiles.get(appearance.source.profileId);
        if (source?.status === "available")
          visit(appearance.source.profileId, source.definition.sections);
      }
    };
    visit(profileId, sections);
  }

  #captureRevisions(
    rootProfileId: string,
    rootSections: ProfileDefinition["sections"],
    previous?: ReadonlyMap<string, ProfileRevision>,
    profiles: ReadonlyMap<string, ProfileEntry> = this.#profiles,
    limit = Number.POSITIVE_INFINITY,
  ): ReadonlyMap<string, ProfileRevision> {
    const revisions = new Map<string, ProfileRevision>();
    const visited = new Set<string>();
    const observe = (profileId: string): ProfileRevision => {
      const existing = revisions.get(profileId);
      if (existing) return existing;
      if (revisions.size >= limit) throw new RangeError("saved projection revision limit");
      const revision = previous?.get(profileId) ?? this.#currentRevision(profileId, profiles);
      revisions.set(profileId, revision);
      return revision;
    };
    const visit = (profileId: string, section: ProfileSection): void => {
      const edge = JSON.stringify([profileId, section]);
      if (visited.has(edge)) return;
      visited.add(edge);
      const revision = observe(profileId);
      if (revision.status !== "available") return;
      const entry = profiles.get(profileId);
      if (entry?.status !== "available") return;
      const definition = entry.definition;
      const current =
        profileId === rootProfileId ? rootSections[section] : definition.sections[section];
      const source = current?.source;
      if (source?.kind === "follow") visit(source.profileId, source.section);
    };
    for (const section of PROFILE_SECTIONS) visit(rootProfileId, section);
    return revisions;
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

  #currentRevision(
    profileId: string,
    profiles: ReadonlyMap<string, ProfileEntry> = this.#profiles,
  ): ProfileRevision {
    const entry = profiles.get(profileId);
    if (!entry) return { profileId, status: "missing" };
    if (entry.status !== "available") return { profileId, status: entry.status };
    return { profileId, status: "available", revision: entry.definition.revision };
  }

  #revisionList(revisions: ReadonlyMap<string, ProfileRevision>): readonly ProfileRevision[] {
    return Object.freeze(
      [...revisions.values()]
        .toSorted((left, right) => compareIds(left.profileId, right.profileId))
        .map((revision) => Object.freeze({ ...revision })),
    );
  }

  #changedRevisions(revisions: ReadonlyMap<string, ProfileRevision>): string[] {
    return [...revisions]
      .filter(([profileId, revision]) => !sameRevision(revision, this.#currentRevision(profileId)))
      .map(([profileId]) => profileId)
      .toSorted(compareIds);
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
