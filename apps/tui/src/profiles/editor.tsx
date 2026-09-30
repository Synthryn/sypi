/** @jsxImportSource sytui */

import { createAppSource } from "sytui";
import { AppShell, Button, Panel, Stack, StatusBar, Switch, Text, cx } from "sytui/ui";
import type { ProfileDraftSaveResult } from "../../../../packages/runtime/src/profiles/drafts.ts";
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
  setAppearanceTheme(profileId: string, theme: "light" | "dark"): void;
  discardDraft(profileId: string): boolean;
  saveDraft(profileId: string): ProfileDraftSaveResult | Promise<ProfileDraftSaveResult>;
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

export function createProfileEditor(initial: ProfileEditorIdentity, peer: ProfileEditorPeer) {
  let identity = initial;
  let resolved: ResolvedProfile | null = null;
  let status = "Temporary preview · Save to publish";
  let selectionRevision = 0;
  let saving = false;
  let disposed = false;

  const appSource = createAppSource({
    initialState: null,
    render: (_state, context) => {
      const columns = context?.viewport.columns ?? 80;
      const rows = context?.viewport.rows ?? 24;
      const theme = themeValue(resolved);
      const provenance = resolved?.sections.appearance.provenance["/theme"];
      const canEdit =
        resolved !== null && resolved.profileId === identity.id && !resolved.draftError;

      return (
        <AppShell
          className={cx("col", "gap-1", "bg-canvas")}
          columns={columns}
          rows={rows}
          label="SyPi profile editor"
          navbar={
            <Stack className={cx("row", "gap-1", "bg-raised")} direction="row" gap={1}>
              <Text className="fg-accent bold" text="SyPi" tone="accent" />
              <Text className="fg-muted" text="profile settings" tone="muted" />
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
                  value: saving ? "saving" : "temporary",
                  tone: "accent",
                },
              ]}
            />
          }
          statusBarLabel="profile editor status"
        >
          <Panel
            className={cx("col", "gap-1", "p-1", "bg-surface", "border-border", "grow")}
            label="profile settings"
          >
            <Text className="fg-accent bold" text={`Profile: ${identity.label}`} tone="accent" />
            <Text className="fg-muted" text={`ID: ${identity.id}`} tone="muted" />
            <Text text={`Appearance: ${theme}`} />
            <Text
              className="fg-muted"
              text={`Source: ${sourceLabel(identity, provenance)}`}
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
            <Text className="fg-muted" text="Preview stays temporary until Save." tone="muted" />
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
            </Stack>
            <Text
              className={status.includes("conflict") ? "fg-danger" : "fg-muted"}
              text={status}
              tone={status.includes("conflict") ? "danger" : "muted"}
            />
          </Panel>
        </AppShell>
      );
    },
  });

  function loadProfile(): void {
    try {
      peer.openDraft(identity.id);
      resolved = peer.resolveDraft(identity.id);
    } catch {
      resolved = null;
      status = "Profile preview unavailable";
    }
  }

  function refresh(): void {
    appSource.invalidate();
  }

  loadProfile();

  return {
    source: appSource,
    toggleTheme(): void {
      if (resolved === null || resolved.profileId !== identity.id || resolved.draftError || saving)
        return;
      peer.setAppearanceTheme(identity.id, themeValue(resolved) === "dark" ? "light" : "dark");
      resolved = peer.resolveDraft(identity.id);
      status = resolved.draftError
        ? "Preview rejected · saved value kept"
        : "Temporary preview · Save to publish";
      refresh();
    },
    discard(): void {
      if (resolved === null || resolved.profileId !== identity.id || saving) return;
      const profileId = identity.id;
      peer.discardDraft(profileId);
      peer.openDraft(profileId);
      resolved = peer.resolveDraft(profileId);
      status = "Changes discarded";
      refresh();
    },
    save(): void {
      if (resolved === null || resolved.profileId !== identity.id || saving) return;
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
            resolved = peer.resolveDraft(profileId);
            status = "Saved";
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
    updateSelectedProfile(next: ProfileEditorIdentity): void {
      if (disposed) return;
      selectionRevision++;
      saving = false;
      identity = next;
      status = "Temporary preview · Save to publish";
      loadProfile();
      refresh();
    },
    dispose(): void {
      disposed = true;
      selectionRevision++;
      appSource.dispose();
    },
  };
}
