/** @jsxImportSource sytui */

import { createAppSource, createControllerSource } from "sytui";
import {
  AppShell,
  Button,
  ConfirmDialog,
  Input,
  Panel,
  Stack,
  StatusBar,
  Switch,
  Text,
  TextInputController,
  cx,
} from "sytui/ui";
import type {
  ProfileDraftAppearanceFreezeResult,
  ProfileDraftAppearanceDetachResult,
  ProfileDraftAppearanceFollowResult,
  ProfileDraftCopyResult,
  ProfileDraftCreateResult,
  ProfileDraftSaveResult,
} from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  FieldProvenance,
  ResolvedProfile,
} from "../../../../packages/runtime/src/profiles/resolve.ts";

export interface ProfileEditorIdentity {
  readonly id: string;
  readonly label: string;
}

export interface ProfileEditorPeer {
  openDraft(profileId: string): void;
  resolveDraft(profileId: string): ResolvedProfile;
  hasUnsavedChanges(profileId: string): boolean;
  setAppearanceTheme(profileId: string, theme: "light" | "dark"): void;
  getAppearanceSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getAppearanceFollowSourceId?(profileId: string): string | undefined;
  setAppearanceFollowSource?(
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftAppearanceFollowResult;
  freezeFollowedAppearance?(profileId: string): ProfileDraftAppearanceFreezeResult;
  detachAppearanceSource?(profileId: string): ProfileDraftAppearanceDetachResult;
  revertAppearanceTheme?(profileId: string): boolean;
  discardDraft(profileId: string): boolean;
  saveDraft(profileId: string): ProfileDraftSaveResult | Promise<ProfileDraftSaveResult>;
  createProfile(displayName: string): ProfileDraftCreateResult | Promise<ProfileDraftCreateResult>;
  deleteProfile?(profileId: string): void | Promise<void>;
  saveDraftAsCopy(
    sourceProfileId: string,
    displayName: string,
  ): ProfileDraftCopyResult | Promise<ProfileDraftCopyResult>;
}

function themeValue(profile: ResolvedProfile | null): string {
  const value = profile?.sections.appearance.values["theme"];
  return typeof value === "string" ? value : "unavailable";
}

function sourceLabel(identity: ProfileEditorIdentity, source: FieldProvenance | undefined): string {
  if (!source) return "unavailable";
  if (source.profileId === null) return source.kind === "configured" ? "configured" : "built-in";
  if (source.profileId !== identity.id) return `inherited from ${source.profileId}`;
  return source.kind === "draft" ? "temporary draft" : "saved here";
}

function sourceText(
  identity: ProfileEditorIdentity,
  source: FieldProvenance | undefined,
  columns: number,
  compact: boolean,
): string {
  const label = sourceLabel(identity, source);
  if (!compact || label.length + "Source: ".length <= columns - 2) return `Source: ${label}`;
  if (!source || source.profileId === null || source.profileId === identity.id)
    return `Source: ${label}`;
  const short = `Source: from ${source.profileId}`;
  return short.length <= columns - 2 ? short : `Source: from\n${source.profileId}`;
}

function appearanceFollowRejection(
  reason: Extract<ProfileDraftAppearanceFollowResult, { status: "invalid" }>["reason"],
): string {
  switch (reason) {
    case "missing-source":
      return "Source missing";
    case "deleted-source":
      return "Source deleted";
    case "unavailable-source":
      return "Source unavailable";
    case "identity-mismatch":
      return "Source identity mismatch";
    case "cycle":
      return "Source cycle rejected";
    case "invalid-draft":
      return "Source rejected";
  }
}

function hasLocalThemeOverride(
  identity: ProfileEditorIdentity,
  profile: ResolvedProfile | null,
): boolean {
  const source = profile?.sections.appearance.provenance["/theme"];
  return source?.profileId === identity.id && (source.kind === "saved" || source.kind === "draft");
}

export function createProfileEditor(
  initial: ProfileEditorIdentity,
  peer: ProfileEditorPeer,
  onClose: () => void,
) {
  let identity = initial;
  let resolved: ResolvedProfile | null = null;
  let status = "Temporary preview · Save to publish";
  let selectionRevision = 0;
  let saving = false;
  let disposed = false;
  let closed = false;
  let closePromptOpen = false;
  let closeStatus = "";
  let deletePromptOpen = false;
  let deletePromptProfileId: string | null = null;
  let deletePromptRevision = -1;
  let profileState: "available" | "pending" | "deleted" | "unknown" = "available";
  let appearanceSourceError: string | undefined;
  const profileDeletionStates = new Map<string, "pending" | "deleted" | "unknown">();
  const profileName = new TextInputController({ maxLength: 120 });
  const appearanceSourceId = new TextInputController();

  const appSource = createAppSource({
    initialState: null,
    render: (_state, context) => {
      const columns = context?.viewport.columns ?? 80;
      const rows = context?.viewport.rows ?? 24;
      const compact = columns <= 40 || rows <= 24;
      const appearanceSourceInputWidth = Math.min(48, Math.max(10, columns - 22));
      const theme = themeValue(resolved);
      const provenance = resolved?.sections.appearance.provenance["/theme"];
      const deleteAvailable = typeof peer.deleteProfile === "function";
      const canEdit =
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !resolved.draftError &&
        !appearanceSourceError;
      const canUseCurrent =
        profileState === "available" && resolved !== null && resolved.profileId === identity.id;
      const appearanceSourceKind = peer.getAppearanceSourceKind?.(identity.id);
      const hasAppearanceFreeze = typeof peer.freezeFollowedAppearance === "function";
      const hasAppearanceFollow = typeof peer.setAppearanceFollowSource === "function";
      const canFreezeAppearance =
        canEdit && !saving && hasAppearanceFreeze && appearanceSourceKind === "follow";
      const hasAppearanceDetach = typeof peer.detachAppearanceSource === "function";
      const canDetachAppearance =
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasAppearanceDetach &&
        (appearanceSourceKind === "follow" || appearanceSourceKind === "snapshot");
      const appearanceDetachLabel = !hasAppearanceDetach
        ? "Detach unsupported"
        : appearanceSourceKind === "follow" || appearanceSourceKind === "snapshot"
          ? "Detach appearance"
          : appearanceSourceKind === "none"
            ? "Already detached"
            : "Appearance source unavailable";
      const canChooseAppearanceSource =
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasAppearanceFollow;
      const appearanceFreezeLabel = !hasAppearanceFreeze
        ? "Snapshot unsupported"
        : appearanceSourceKind === "follow"
          ? "Freeze appearance"
          : appearanceSourceKind === "snapshot"
            ? "Already a snapshot"
            : appearanceSourceKind === "none"
              ? "No followed appearance"
              : "Appearance source unavailable";
      const appearanceFreezeText = compact
        ? appearanceSourceKind === "follow"
          ? "Freeze"
          : appearanceSourceKind === "snapshot"
            ? "Snapshot"
            : appearanceSourceKind === "none"
              ? "No follow"
              : hasAppearanceFreeze
                ? "Unavailable"
                : "Unsupported"
        : appearanceFreezeLabel;
      const appearanceDetachText = compact
        ? appearanceSourceKind === "follow" || appearanceSourceKind === "snapshot"
          ? "Detach"
          : appearanceSourceKind === "none"
            ? "Detached"
            : hasAppearanceDetach
              ? "Unavailable"
              : "Unsupported"
        : appearanceDetachLabel;
      const hasThemeRevert = typeof peer.revertAppearanceTheme === "function";
      const canRevertTheme =
        canEdit && !saving && hasLocalThemeOverride(identity, resolved) && hasThemeRevert;
      const failed = /conflict|failed|invalid|required/u.test(status);

      return (
        <AppShell
          className={cx("col", compact ? undefined : "gap-1", "bg-canvas")}
          columns={columns}
          rows={rows}
          label="SyPi profile editor"
          navbar={
            <Stack className={cx("row", "gap-1", "bg-raised")} direction="row" gap={1}>
              <Text className="fg-accent bold" text="SyPi" tone="accent" />
              <Text className="fg-muted" text="profile settings" tone="muted" />
              <Button
                id="profile-editor-close"
                label="Close editor"
                commandId="profile.close.request"
                disabled={saving || profileState === "pending"}
                className="bg-surface"
              >
                Close
              </Button>
            </Stack>
          }
          navbarLabel="profile editor header"
          contentLabel="profile editor content"
          statusBar={
            <StatusBar
              columns={columns}
              label="profile status"
              items={[
                {
                  id: "draft",
                  label: "profile",
                  value: saving || profileState === "pending" ? "saving" : "temporary",
                  tone: "accent",
                },
              ]}
            />
          }
          statusBarLabel="profile editor status"
        >
          <Panel
            className={cx(
              "col",
              compact ? undefined : "gap-1",
              "p-1",
              "bg-surface",
              "border-border",
              "grow",
            )}
            label="profile settings"
          >
            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
              <Text className="fg-accent bold" text={`Profile: ${identity.label}`} tone="accent" />
              <Text className="fg-muted" text={`ID: ${identity.id}`} tone="muted" />
            </Stack>
            <Text text={`Appearance: ${theme}`} />
            <Text
              className="fg-muted"
              text={sourceText(identity, provenance, columns, compact)}
              tone="muted"
            />
            {resolved?.draftError ? (
              <Text
                className="fg-danger"
                text="Preview rejected · saved value kept"
                tone="danger"
              />
            ) : null}
            <Switch
              columns={columns}
              label="Dark appearance"
              checked={theme === "dark"}
              disabled={!canEdit || saving}
              commandId="profile.theme.toggle"
            />
            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
              <Button
                label={hasThemeRevert ? "Revert theme" : "Theme revert unsupported"}
                commandId="profile.theme.revert"
                disabled={!canRevertTheme}
                className="bg-raised"
              >
                {hasThemeRevert ? "Revert theme" : "Revert unsupported"}
              </Button>
              <Button
                label={appearanceFreezeLabel}
                commandId="profile.appearance.freeze"
                disabled={!canFreezeAppearance}
                className="bg-raised"
              >
                {appearanceFreezeText}
              </Button>
              <Button
                label={appearanceDetachLabel}
                commandId="profile.appearance.detach"
                disabled={!canDetachAppearance}
                className="bg-raised"
              >
                {appearanceDetachText}
              </Button>
            </Stack>
            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
              <Text className="fg-muted" text="Follow ID:" tone="muted" />
              <Input
                controller={appearanceSourceId}
                disabled={!canChooseAppearanceSource}
                label="Appearance follow source ID"
                placeholder="Saved profile ID"
                style={{ layout: { width: { kind: "cells", value: appearanceSourceInputWidth } } }}
              />
              <Button
                label={
                  hasAppearanceFollow ? "Follow appearance source" : "Source choice unsupported"
                }
                commandId="profile.appearance.follow"
                disabled={!canChooseAppearanceSource}
                className="bg-raised"
                style={{ layout: { width: { kind: "cells", value: 8 } } }}
              >
                Set
              </Button>
            </Stack>
            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
              <Button
                label="Discard"
                commandId="profile.discard"
                disabled={resolved === null || resolved.profileId !== identity.id || saving}
                className="bg-raised"
              >
                Discard
              </Button>
              <Button
                label="Save"
                commandId="profile.save"
                disabled={!canEdit || saving}
                className="bg-accent fg-text"
              >
                Save
              </Button>
              <Button
                id="profile-editor-delete"
                label={deleteAvailable ? "Delete profile" : "Delete unsupported"}
                commandId="profile.delete.request"
                disabled={!deleteAvailable || profileState !== "available" || saving}
                className="bg-raised"
              >
                {deleteAvailable ? "Delete" : "Delete unsupported"}
              </Button>
            </Stack>
            <Input
              controller={profileName}
              disabled={saving || profileState === "pending"}
              label="New profile name"
              placeholder="Profile name"
            />
            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
              <Button
                label="Create profile"
                commandId="profile.create"
                disabled={saving || profileState === "pending"}
                className="bg-raised"
              >
                Create profile
              </Button>
              <Button
                label="Save as copy"
                commandId="profile.copy"
                disabled={!canUseCurrent || saving}
                className="bg-raised"
              >
                Save as copy
              </Button>
            </Stack>
            <Text
              className={failed ? "fg-danger" : "fg-muted"}
              text={status}
              tone={failed ? "danger" : "muted"}
            />
          </Panel>
          <ConfirmDialog
            columns={columns}
            label="Unsaved profile changes"
            title="Save changes before closing?"
            message="Your profile draft has unsaved changes."
            description={closeStatus}
            open={closePromptOpen}
            invokerId="profile-editor-close"
            confirmLabel="Save and close"
            cancelLabel="Cancel"
            confirmCommandId="profile.close.save"
            cancelCommandId="profile.close.cancel"
            closeCommandId="profile.close.dismiss"
            defaultAction="cancel"
            loading={saving}
          >
            <Button
              label="Discard changes"
              commandId="profile.close.discard"
              disabled={saving}
              className="bg-raised"
            >
              Discard changes
            </Button>
          </ConfirmDialog>
          <ConfirmDialog
            columns={columns}
            label="Delete profile"
            title={`Delete ${identity.id}?`}
            message="Future uses defaults."
            description="Admitted settings stay unchanged."
            open={deletePromptOpen}
            invokerId="profile-editor-delete"
            severity="destructive"
            confirmLabel="Confirm delete"
            cancelLabel="Keep profile"
            confirmCommandId="profile.delete.confirm"
            cancelCommandId="profile.delete.cancel"
            closeCommandId="profile.delete.dismiss"
            defaultAction="cancel"
            loading={saving}
          />
        </AppShell>
      );
    },
  });

  function loadProfile(): void {
    appearanceSourceError = undefined;
    if (profileState !== "available") {
      resolved = null;
      return;
    }
    let opened = true;
    try {
      peer.openDraft(identity.id);
    } catch {
      opened = false;
    }
    let current: ResolvedProfile;
    try {
      current = peer.resolveDraft(identity.id);
    } catch {
      resolved = null;
      status = "Profile preview unavailable";
      return;
    }
    if (
      current.warnings.some(
        ({ profileId, reason }) => profileId === identity.id && reason === "deleted-source",
      )
    ) {
      profileState = "deleted";
      profileDeletionStates.set(identity.id, "deleted");
      resolved = null;
      status = "Profile deleted · future defaults";
      return;
    }
    if (!opened) {
      resolved = null;
      status = "Profile preview unavailable";
      return;
    }
    resolved = current;
    appearanceSourceId.setValue(peer.getAppearanceFollowSourceId?.(identity.id) ?? "");
  }

  function refresh(): void {
    appSource.invalidate();
  }

  function closePresentation(): void {
    closed = true;
    closePromptOpen = false;
    deletePromptOpen = false;
    deletePromptProfileId = null;
    closeStatus = "";
    saving = false;
    selectionRevision++;
    refresh();
    onClose();
  }

  function createOrCopy(
    profileId: string,
    revision: number,
    operation: "create" | "copy",
    request: () =>
      | ProfileDraftCreateResult
      | ProfileDraftCopyResult
      | Promise<ProfileDraftCreateResult>
      | Promise<ProfileDraftCopyResult>,
  ): void {
    if (saving || disposed || closed) return;
    saving = true;
    status = operation === "create" ? "Creating profile" : "Saving as copy";
    refresh();
    const stillSelected = (): boolean =>
      !disposed && revision === selectionRevision && identity.id === profileId;
    const fail = (message: string): void => {
      if (!stillSelected()) return;
      saving = false;
      status = message;
      refresh();
    };
    let response:
      | ProfileDraftCreateResult
      | ProfileDraftCopyResult
      | Promise<ProfileDraftCreateResult>
      | Promise<ProfileDraftCopyResult>;
    try {
      response = request();
    } catch {
      fail(`${operation === "create" ? "Create" : "Copy"} failed · draft kept`);
      return;
    }
    void Promise.resolve(response).then(
      (result) => {
        if (!stillSelected()) return;
        saving = false;
        if (result.status === "created" || result.status === "copied") {
          identity = { id: result.profile.id, label: result.profile.displayName };
          selectionRevision++;
          profileState = profileDeletionStates.get(identity.id) ?? "available";
          profileName.setValue("");
          status = operation === "create" ? "Profile created" : "Saved as copy";
          loadProfile();
        } else if (result.status === "conflict") {
          status = "Copy conflict · draft kept";
        } else {
          status = `${operation === "create" ? "Create" : "Copy"} invalid · draft kept`;
        }
        refresh();
        return null;
      },
      () => {
        fail(`${operation === "create" ? "Create" : "Copy"} failed · draft kept`);
        return null;
      },
    );
  }

  loadProfile();

  const source = createControllerSource({
    controllers: { profileName, appearanceSourceId },
    source: appSource,
  });

  return {
    source,
    requestClose(): void {
      if (disposed || closed || saving || closePromptOpen || deletePromptOpen) return;
      if (profileState === "pending") return;
      if (profileState !== "available") {
        closePresentation();
        return;
      }
      try {
        if (peer.hasUnsavedChanges(identity.id)) {
          closeStatus = "";
          closePromptOpen = true;
          status = "Unsaved profile changes";
          refresh();
          return;
        }
        closePresentation();
      } catch {
        status = "Close check failed · draft kept";
        refresh();
      }
    },
    saveAndClose(): void {
      if (disposed || closed || saving || !closePromptOpen) return;
      if (appearanceSourceError || resolved?.draftError) {
        closeStatus = "Draft invalid · correct the appearance source before saving";
        status = closeStatus;
        refresh();
        return;
      }
      const profileId = identity.id;
      const revision = selectionRevision;
      const stillSelected = (): boolean =>
        !disposed && !closed && revision === selectionRevision && identity.id === profileId;
      const fail = (message: string): void => {
        if (!stillSelected()) return;
        saving = false;
        status = message;
        closeStatus = message;
        refresh();
      };
      saving = true;
      status = "Saving profile before close";
      closeStatus = "Saving profile";
      refresh();
      let response: ProfileDraftSaveResult | Promise<ProfileDraftSaveResult>;
      try {
        response = peer.saveDraft(profileId);
      } catch {
        fail("Save failed · draft kept");
        return;
      }
      void Promise.resolve(response).then(
        (result) => {
          if (!stillSelected()) return null;
          if (result.status === "saved") {
            closePresentation();
            return null;
          }
          fail(
            result.status === "conflict"
              ? "Save conflict · draft kept"
              : "Draft invalid · saved value kept",
          );
          return null;
        },
        () => {
          fail("Save failed · draft kept");
          return null;
        },
      );
    },
    discardAndClose(): void {
      if (disposed || closed || saving || !closePromptOpen) return;
      const profileId = identity.id;
      const revision = selectionRevision;
      try {
        if (!peer.discardDraft(profileId)) {
          closeStatus = "Discard failed · draft kept";
          status = closeStatus;
          refresh();
          return;
        }
      } catch {
        closeStatus = "Discard failed · draft kept";
        status = closeStatus;
        refresh();
        return;
      }
      if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
      closePresentation();
    },
    cancelClose(): void {
      if (disposed || closed || saving || !closePromptOpen) return;
      closePromptOpen = false;
      closeStatus = "";
      status = "Close canceled · draft kept";
      refresh();
    },
    requestDelete(): void {
      if (
        disposed ||
        closed ||
        saving ||
        closePromptOpen ||
        deletePromptOpen ||
        profileState !== "available"
      )
        return;
      if (!peer.deleteProfile) {
        status = "Deletion unsupported by this client";
        refresh();
        return;
      }
      deletePromptProfileId = identity.id;
      deletePromptRevision = selectionRevision;
      deletePromptOpen = true;
      status = "Delete confirmation required";
      refresh();
    },
    confirmDelete(): void {
      if (disposed || closed || saving || !deletePromptOpen) return;
      const profileId = deletePromptProfileId;
      const revision = deletePromptRevision;
      if (
        profileId === null ||
        disposed ||
        closed ||
        revision !== selectionRevision ||
        identity.id !== profileId
      )
        return;
      if (!peer.deleteProfile) {
        deletePromptOpen = false;
        deletePromptProfileId = null;
        status = "Deletion unsupported by this client";
        refresh();
        return;
      }
      saving = true;
      profileState = "pending";
      profileDeletionStates.set(profileId, "pending");
      resolved = null;
      status = "Deleting profile";
      deletePromptOpen = false;
      deletePromptProfileId = null;
      refresh();
      const settle = (state: "deleted" | "unknown"): void => {
        if (profileDeletionStates.get(profileId) !== "pending") return;
        profileDeletionStates.set(profileId, state);
        if (disposed || closed || identity.id !== profileId) return;
        saving = false;
        profileState = state;
        resolved = null;
        status =
          state === "deleted"
            ? "Profile deleted · future defaults"
            : "Delete failed · outcome unknown; profile may have changed";
        refresh();
      };
      let response: void | Promise<void>;
      try {
        response = peer.deleteProfile(profileId);
      } catch {
        settle("unknown");
        return;
      }
      void Promise.resolve(response).then(
        () => {
          settle("deleted");
          return null;
        },
        () => {
          settle("unknown");
          return null;
        },
      );
    },
    cancelDelete(): void {
      if (disposed || closed || saving || !deletePromptOpen) return;
      const profileId = deletePromptProfileId;
      const revision = deletePromptRevision;
      deletePromptOpen = false;
      deletePromptProfileId = null;
      if (revision !== selectionRevision || profileId !== identity.id) return;
      status = "Deletion canceled · profile kept";
      refresh();
    },
    toggleTheme(): void {
      if (
        closed ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError ||
        saving
      )
        return;
      peer.setAppearanceTheme(identity.id, themeValue(resolved) === "dark" ? "light" : "dark");
      resolved = peer.resolveDraft(identity.id);
      status = resolved.draftError
        ? "Preview rejected · saved value kept"
        : "Temporary preview · Save to publish";
      refresh();
    },
    revertTheme(): void {
      if (
        disposed ||
        closed ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError ||
        saving
      )
        return;
      if (!peer.revertAppearanceTheme) {
        status = "This client cannot revert";
        refresh();
        return;
      }
      if (!hasLocalThemeOverride(identity, resolved)) return;
      const profileId = identity.id;
      try {
        if (!peer.revertAppearanceTheme(profileId)) return;
        resolved = peer.resolveDraft(profileId);
      } catch {
        status = "Theme revert failed · draft kept";
        refresh();
        return;
      }
      status = resolved.draftError
        ? "Preview rejected · saved value kept"
        : "Temporary preview · Save to publish";
      refresh();
    },
    freezeAppearance(): void {
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError
      )
        return;
      if (!peer.freezeFollowedAppearance || !peer.getAppearanceSourceKind) {
        status = "Appearance snapshot unsupported";
        refresh();
        return;
      }
      const profileId = identity.id;
      const sourceKind = peer.getAppearanceSourceKind(profileId);
      if (sourceKind !== "follow") {
        status =
          sourceKind === "snapshot"
            ? "Appearance is already a snapshot"
            : sourceKind === "none"
              ? "No followed appearance to freeze"
              : "Appearance source unavailable";
        refresh();
        return;
      }
      let result: ProfileDraftAppearanceFreezeResult;
      try {
        result = peer.freezeFollowedAppearance(profileId);
      } catch {
        status = "Appearance snapshot failed · draft kept";
        refresh();
        return;
      }
      if (result.status === "frozen") {
        resolved = peer.resolveDraft(profileId);
        status = "Appearance frozen in draft · Save to publish";
      } else if (result.status === "conflict") {
        status = "Freeze conflict · draft kept";
      } else if (result.status === "invalid") {
        status = "Appearance snapshot invalid · draft kept";
      } else {
        status = "No followed appearance to freeze";
      }
      refresh();
    },
    detachAppearance(): void {
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      if (!peer.detachAppearanceSource || !peer.getAppearanceSourceKind) {
        status = "Appearance detach unsupported";
        refresh();
        return;
      }
      const profileId = identity.id;
      const sourceKind = peer.getAppearanceSourceKind(profileId);
      if (sourceKind !== "follow" && sourceKind !== "snapshot") {
        status =
          sourceKind === "none" ? "Appearance already detached" : "Appearance source unavailable";
        refresh();
        return;
      }
      let result: ProfileDraftAppearanceDetachResult;
      try {
        result = peer.detachAppearanceSource(profileId);
      } catch {
        status = "Appearance detach failed · draft kept";
        refresh();
        return;
      }
      if (result.status === "detached") {
        appearanceSourceError = undefined;
        appearanceSourceId.setValue("");
        resolved = peer.resolveDraft(profileId);
        status = resolved.draftError
          ? "Appearance detached · correct remaining draft error before saving"
          : "Appearance detached in draft · Save to publish";
      } else if (result.status === "conflict") {
        status = "Detach conflict · draft kept";
      } else if (result.status === "invalid") {
        appearanceSourceError = result.error;
        status = "Appearance detach invalid · draft kept";
      } else {
        status = "Appearance already detached";
      }
      refresh();
    },
    followAppearanceSource(): void {
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      if (!peer.setAppearanceFollowSource) {
        appearanceSourceError = "source choice unsupported";
        status = "Appearance source choice unsupported";
        refresh();
        return;
      }
      const sourceProfileId = appearanceSourceId.snapshot.value;
      if (!sourceProfileId.trim()) {
        appearanceSourceError = "source ID required";
        status = "Appearance source ID required";
        refresh();
        return;
      }
      const profileId = identity.id;
      let result: ProfileDraftAppearanceFollowResult;
      try {
        result = peer.setAppearanceFollowSource(profileId, sourceProfileId);
      } catch {
        appearanceSourceError = "source update failed";
        status = "Appearance source update failed · draft kept";
        refresh();
        return;
      }
      if (result.status === "conflict") {
        appearanceSourceError = "source changed since the draft opened";
        status = "Appearance source conflict · draft kept";
        refresh();
        return;
      }
      try {
        resolved = peer.resolveDraft(profileId);
      } catch {
        appearanceSourceError = "preview unavailable";
        status = "Appearance preview unavailable · draft kept";
        refresh();
        return;
      }
      appearanceSourceError =
        result.status === "invalid" ? result.error : (resolved.draftError ?? undefined);
      status =
        result.status === "invalid"
          ? `${appearanceFollowRejection(result.reason)} · draft kept`
          : resolved.draftError
            ? "Appearance source rejected · draft kept"
            : `Following ${sourceProfileId} · ${themeValue(resolved)} · ${sourceLabel(identity, resolved.sections.appearance.provenance["/theme"])}`;
      refresh();
    },
    discard(): void {
      if (closed || resolved === null || resolved.profileId !== identity.id || saving) return;
      const profileId = identity.id;
      peer.discardDraft(profileId);
      peer.openDraft(profileId);
      resolved = peer.resolveDraft(profileId);
      appearanceSourceError = undefined;
      appearanceSourceId.setValue(peer.getAppearanceFollowSourceId?.(profileId) ?? "");
      status = "Changes discarded";
      refresh();
    },
    save(): void {
      if (
        closed ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError ||
        saving
      )
        return;
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Saving profile";
      refresh();
      let response: ProfileDraftSaveResult | Promise<ProfileDraftSaveResult>;
      try {
        response = peer.saveDraft(profileId);
      } catch {
        if (revision === selectionRevision && identity.id === profileId) {
          saving = false;
          status = "Save failed · draft kept";
          refresh();
        }
        return;
      }
      void Promise.resolve(response).then(
        (result) => {
          if (disposed || revision !== selectionRevision || identity.id !== profileId) return null;
          saving = false;
          if (result.status === "saved") {
            loadProfile();
            if (profileState === "available" && resolved) status = "Saved";
          } else if (result.status === "conflict") {
            resolved = peer.resolveDraft(profileId);
            status = "Save conflict · draft kept";
          } else {
            resolved = peer.resolveDraft(profileId);
            status = "Draft invalid · saved value kept";
          }
          refresh();
          return null;
        },
        () => {
          if (disposed || revision !== selectionRevision || identity.id !== profileId) return null;
          saving = false;
          status = "Save failed · draft kept";
          refresh();
          return null;
        },
      );
    },
    create(): void {
      if (closed || disposed || profileState === "pending") return;
      const profileId = identity.id;
      const revision = selectionRevision;
      const displayName = profileName.snapshot.value;
      createOrCopy(profileId, revision, "create", () => peer.createProfile(displayName));
    },
    saveAsCopy(): void {
      if (
        closed ||
        disposed ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        appearanceSourceError
      )
        return;
      const profileId = identity.id;
      const revision = selectionRevision;
      const displayName = profileName.snapshot.value;
      createOrCopy(profileId, revision, "copy", () => peer.saveDraftAsCopy(profileId, displayName));
    },
    updateSelectedProfile(next: ProfileEditorIdentity): void {
      if (disposed || closed) return;
      selectionRevision++;
      saving = false;
      closePromptOpen = false;
      deletePromptOpen = false;
      deletePromptProfileId = null;
      closeStatus = "";
      identity = next;
      profileState = profileDeletionStates.get(next.id) ?? "available";
      status =
        profileState === "pending"
          ? "Deletion in progress"
          : profileState === "deleted"
            ? "Profile deleted · future defaults"
            : profileState === "unknown"
              ? "Delete failed · outcome unknown; profile may have changed"
              : "Temporary preview · Save to publish";
      loadProfile();
      refresh();
    },
    dispose(): void {
      disposed = true;
      selectionRevision++;
      source.dispose();
      profileName.dispose();
      appearanceSourceId.dispose();
    },
  };
}
