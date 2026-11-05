/** @jsxImportSource @sytui/react */
import type { UIActionContext } from "sytui";
import {
  Button,
  Checkbox,
  Dialog,
  Overlay,
  Stack,
  Text,
  useApp,
  useRenderContext,
  useSyncExternalStore,
} from "@sytui/react";
import { useLayoutEffect, type ReactElement, type ReactNode } from "react";
import type { QuitChoice } from "../../../../packages/runtime/src/service/quit-settings.ts";

import type { ExitPeer } from "../../../../packages/client/src/exit-peer.ts";

type ExitActions = Record<string, (context?: UIActionContext) => void | Promise<void>>;

/** What the exit UI shows; a new object after every change. */
export interface ExitDialogState {
  readonly dialog: "quit" | "settings" | null;
  readonly pending: boolean;
  readonly remember: boolean;
  readonly choice: QuitChoice;
  readonly error: string;
}

/** Host-owned exit state and commands, shared by both presentations and onboarding. */
export function createExitDialog(options: {
  /** The wrapped UI's commands; they stay routable unless a dialog is open. */
  actions: ExitActions;
  peer: ExitPeer;
  /** The quit behavior the user chose, reported before the application closes. */
  onQuit(behavior: QuitChoice): void;
}) {
  let state: ExitDialogState = {
    dialog: null,
    pending: false,
    remember: false,
    choice: null,
    error: "",
  };
  let disposed = false;
  // The root binds `useApp().exit`; closing before it is mounted has nothing to close.
  let exitApplication: (() => void) | undefined;
  const close = (behavior: QuitChoice): void => {
    options.onQuit(behavior);
    exitApplication?.();
  };
  const listeners = new Set<() => void>();
  const update = (next: Partial<ExitDialogState>) => {
    state = { ...state, ...next };
    if (!disposed) for (const listener of listeners) listener();
  };
  async function run(operation: () => Promise<void>) {
    if (disposed || state.pending) return;
    update({ pending: true, error: "" });
    try {
      await operation();
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      update({ pending: false });
    }
  }
  async function finish(behavior: Exclude<QuitChoice, null>) {
    if (state.remember) await options.peer.remember(behavior);
    await options.peer.quit(behavior);
    close(behavior);
  }
  function requestQuit() {
    if (state.dialog || state.pending || disposed) return;
    return run(async () => {
      const { active, choice } = await options.peer.state();
      update({ choice });
      if (!active) close(null);
      else if (choice !== null) await finish(choice);
      else update({ remember: false, dialog: "quit" });
    });
  }
  const hostActions: ExitActions = {
    "host.quit": requestQuit,
    "host.quit.settings": () =>
      run(async () => {
        update({ choice: (await options.peer.state()).choice, dialog: "settings" });
      }),
    "host.quit.remember": () => {
      if (state.dialog === "quit" && !state.pending) update({ remember: !state.remember });
    },
    "host.quit.background": () =>
      state.dialog === "quit" ? run(() => finish("continue")) : undefined,
    "host.quit.stop": () => (state.dialog === "quit" ? run(() => finish("stop")) : undefined),
    "host.quit.cancel": () => {
      if (!state.pending) update({ dialog: null, error: "" });
    },
    ...Object.fromEntries(
      ([null, "continue", "stop"] as const).map((value) => [
        `host.quit.preference.${value ?? "ask"}`,
        () =>
          state.dialog === "settings"
            ? run(async () => {
                await options.peer.remember(value);
                update({ choice: value });
              })
            : undefined,
      ]),
    ),
  };
  // Looked up per dispatch: an open dialog hides the wrapped UI's commands.
  const actions = new Proxy(hostActions, {
    get: (target, key) =>
      Reflect.get(target, key) ??
      (state.dialog || typeof key !== "string" ? undefined : options.actions[key]),
  });
  return {
    actions,
    requestQuit,
    /** Close the application through `exit` from now on; returns the unbinding. */
    bindExit(exit: () => void): () => void {
      exitApplication = exit;
      return () => {
        if (exitApplication === exit) exitApplication = undefined;
      };
    },
    getSnapshot: (): ExitDialogState => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}

/** The wrapped UI with the quit controls, or the open quit dialog in its place. */
export function ExitDialogShell({
  exit,
  children,
}: {
  exit: ReturnType<typeof createExitDialog>;
  /** Renders the wrapped UI for the rows left after the quit chrome. */
  children: (viewport: { columns: number; rows: number }) => ReactNode;
}): ReactElement {
  const { dialog, pending, remember, choice, error } = useSyncExternalStore(
    exit.subscribe,
    exit.getSnapshot,
  );
  const app = useApp();
  useLayoutEffect(() => exit.bindExit(() => app.exit()), [exit, app]);
  const { columns, rows } = useRenderContext().viewport;
  // Wide terminals overlay the quit controls on the top row's right edge, like a title bar.
  const overlayChrome = columns >= 80;
  const contentRows = overlayChrome ? rows : Math.max(1, rows - 1);
  const quitChrome = (
    <Stack
      direction="row"
      gap={2}
      className="row h-1 justify-end px-1"
      {...(overlayChrome ? { style: { layout: { width: { kind: "cells", value: 21 } } } } : {})}
    >
      <Button
        label="Quit settings"
        commandId="host.quit.settings"
        className="h-1 p-0 fg-muted"
        style={{ layout: { width: { kind: "cells", value: 13 } } }}
      />
      <Button
        label="Quit"
        commandId="host.quit"
        className="h-1 p-0 fg-muted"
        style={{ layout: { width: { kind: "cells", value: 4 } } }}
      />
    </Stack>
  );
  if (dialog) {
    return (
      <Stack direction="column" className="col w-full h-full">
        <Dialog
          label={dialog === "quit" ? "Quit with work running?" : "Quit settings"}
          open
          columns={columns}
          close={null}
          dismissible={!pending}
          closeOnEscape={!pending}
          closeOnOutsideClick={false}
          closeCommandId={dialog === "quit" ? "host.quit.stop" : "host.quit.cancel"}
          className="col gap-1 p-1 bg-surface border border-border rounded-lg"
        >
          {dialog === "quit" ? (
            <>
              <Text className="bold" text="Quit with work running?" />
              <Text text="Active or queued work remains. Choose what happens when this UI closes." />
              <Button
                variant="primary"
                label="Keep running in background"
                commandId="host.quit.background"
                disabled={pending}
              />
              <Button
                label="Stop and quit"
                commandId="host.quit.stop"
                variant="danger"
                disabled={pending}
              />
              <Checkbox
                label="Remember my choice"
                commandId="host.quit.remember"
                checked={remember}
                disabled={pending}
              />
            </>
          ) : (
            <>
              <Text
                text={`When quitting with work: ${choice === null ? "Ask each time" : choice === "continue" ? "Keep running in background" : "Stop and quit"}`}
              />
              <Button
                label="Ask each time"
                commandId="host.quit.preference.ask"
                disabled={pending}
              />
              <Button
                label="Keep running in background"
                commandId="host.quit.preference.continue"
                disabled={pending}
              />
              <Button
                label="Stop and quit"
                commandId="host.quit.preference.stop"
                disabled={pending}
              />
            </>
          )}
          <Button
            variant="ghost"
            label={dialog === "quit" ? "Cancel" : "Close settings"}
            commandId="host.quit.cancel"
            disabled={pending}
          />
          {pending ? <Text text="Waiting for runtime confirmation…" /> : null}
          {error ? <Text text={error} /> : null}
        </Dialog>
      </Stack>
    );
  }
  return (
    <Stack direction="column" className="col w-full h-full">
      <Stack
        direction="column"
        className="overflow-clip"
        style={{ layout: { height: { kind: "cells", value: contentRows } } }}
      >
        {children({ columns, rows: contentRows })}
      </Stack>
      {/* Narrow terminals keep quit controls below the content so the brand stays on top. */}
      {overlayChrome ? (
        <Overlay layer="chrome" placementRow={0} placementRight={0}>
          {quitChrome}
        </Overlay>
      ) : (
        quitChrome
      )}
      {error ? <Text text={error} /> : null}
    </Stack>
  );
}
