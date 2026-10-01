/** @jsxImportSource sytui */

import { createAppSource, type AppSource } from "sytui";
import { Button, Stack, cx } from "sytui/ui";
import { createClientSession } from "../../../../packages/client/src/session.ts";
import { createProfileEditor, type ProfileEditorPeer } from "../profiles/editor.tsx";
import {
  createRuntimeClientShell,
  type RuntimeClientPeer,
  type RuntimeClientSnapshot,
} from "../shell/shell.tsx";

export interface ClientWorkspaceOptions {
  readonly initialSnapshot: RuntimeClientSnapshot;
  readonly initialSnapshotFrame: Uint8Array;
  readonly profilePeer: ProfileEditorPeer;
  readonly requestResync: (reason: string) => void;
  readonly sendFrame: RuntimeClientPeer;
}

type WorkspaceView = "session" | "profiles";

/** Owns one runtime session and its persistent session/profile presentations. */
export function createClientWorkspace(options: ClientWorkspaceOptions) {
  let disposed = false;
  let view: WorkspaceView = "session";
  let runtimeSnapshot = options.initialSnapshot;
  const shell = createRuntimeClientShell(options.initialSnapshot, options.sendFrame);
  const session = createClientSession(
    (snapshot) => {
      if (disposed) return;
      runtimeSnapshot = snapshot;
      shell.updateSnapshot(snapshot);
    },
    (reason) => {
      if (!disposed) options.requestResync(reason);
    },
  );
  session.setConnection(options.initialSnapshot.connection);
  const seeded = session.replaceSnapshot(options.initialSnapshotFrame, options.initialSnapshot);
  if (seeded.status !== "applied") {
    shell.dispose();
    throw new Error(`Initial runtime snapshot rejected: ${seeded.reason}`);
  }

  let editorClosed = false;
  let editorLive = true;
  let editor!: ReturnType<typeof createProfileEditor>;
  let unsubscribeEditor: (() => void) | undefined;

  function invalidate(): void {
    if (!disposed) appSource.updateState((revision) => revision + 1);
  }

  function stopEditor(): void {
    if (!editorLive) return;
    editorLive = false;
    unsubscribeEditor?.();
    unsubscribeEditor = undefined;
    editor.dispose();
  }

  function createEditor(): void {
    editorClosed = false;
    editorLive = true;
    editor = createProfileEditor(runtimeSnapshot.profile, options.profilePeer, () => {
      if (disposed || editorClosed) return;
      editorClosed = true;
      view = "session";
      stopEditor();
      invalidate();
    });
    unsubscribeEditor = editor.source.subscribe(invalidate);
  }

  const appSource = createAppSource({
    initialState: 0,
    render: (_revision, context) => {
      const columns = context?.viewport.columns ?? 80;
      const rows = context?.viewport.rows ?? 24;
      const activeSource = view === "session" ? shell.source : editor.source;
      const child = activeSource.render(activeSource.getSnapshot(), {
        // The public navigation buttons occupy three rows in the native layout.
        viewport: { columns, rows: Math.max(1, rows - 3) },
      });

      return (
        <Stack className={cx("col", "h-full", "overflow-clip", "bg-canvas")} direction="column">
          <Stack className={cx("row", "gap-1", "bg-raised")} direction="row" gap={1}>
            <Button
              label="Session"
              commandId="workspace.session"
              disabled={view === "session"}
              className="bg-surface"
            >
              Session
            </Button>
            <Button
              label="Profiles"
              commandId="workspace.profiles"
              disabled={view === "profiles"}
              className="bg-surface"
            >
              Profiles
            </Button>
          </Stack>
          <Stack className={cx("col", "grow", "overflow-clip")} direction="column">
            {child}
          </Stack>
        </Stack>
      );
    },
  });

  createEditor();

  const source: AppSource<number> = {
    getSnapshot: () => appSource.getSnapshot(),
    subscribe: (listener) => appSource.subscribe(listener),
    render: (revision, context) => appSource.render(revision, context),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubscribeShell();
      stopEditor();
      appSource.dispose();
      shell.dispose();
    },
  };

  function showSession(): void {
    if (disposed) return;
    view = "session";
    invalidate();
  }

  function showProfiles(): void {
    if (disposed) return;
    if (editorClosed) createEditor();
    view = "profiles";
    invalidate();
  }

  const actions = {
    "workspace.session": showSession,
    "workspace.profiles": showProfiles,
    "message.submit": () => {
      if (!disposed) shell.submit();
    },
    "profile.close.request": () => {
      if (!disposed) editor.requestClose();
    },
    "profile.close.save": () => {
      if (!disposed) editor.saveAndClose();
    },
    "profile.close.discard": () => {
      if (!disposed) editor.discardAndClose();
    },
    "profile.close.cancel": () => {
      if (!disposed) editor.cancelClose();
    },
    "profile.close.dismiss": () => {
      if (!disposed) editor.cancelClose();
    },
    "profile.delete.request": () => {
      if (!disposed) editor.requestDelete();
    },
    "profile.delete.confirm": () => {
      if (!disposed) editor.confirmDelete();
    },
    "profile.delete.cancel": () => {
      if (!disposed) editor.cancelDelete();
    },
    "profile.delete.dismiss": () => {
      if (!disposed) editor.cancelDelete();
    },
    "profile.theme.toggle": () => {
      if (!disposed) editor.toggleTheme();
    },
    "profile.theme.revert": () => {
      if (!disposed) editor.revertTheme();
    },
    "profile.appearance.freeze": () => {
      if (!disposed) editor.freezeAppearance();
    },
    "profile.appearance.detach": () => {
      if (!disposed) editor.detachAppearance();
    },
    "profile.appearance.follow": () => {
      if (!disposed) editor.followAppearanceSource();
    },
    "profile.discard": () => {
      if (!disposed) editor.discard();
    },
    "profile.save": () => {
      if (!disposed) editor.save();
    },
    "profile.create": () => {
      if (!disposed) editor.create();
    },
    "profile.copy": () => {
      if (!disposed) editor.saveAsCopy();
    },
  };

  const unsubscribeShell = shell.source.subscribe(invalidate);

  return { actions, session, source };
}
