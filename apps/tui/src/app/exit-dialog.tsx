/** @jsxImportSource sytui */
import { createAppSource, type AppSource, type UIActionContext } from "sytui";
import { Button, Checkbox, Dialog, Overlay, Stack, Text } from "sytui/ui";
import { resolveViewportTree } from "@sytui/jsx";
import type { QuitChoice } from "../../../../packages/runtime/src/service/quit-settings.ts";

import type { ExitPeer } from "../../../../packages/client/src/exit-peer.ts";

/** Host-owned exit UI, shared by both presentations and onboarding. */
export function createExitDialog(options: {
  source: AppSource<number>;
  actions: Record<string, (context?: UIActionContext) => void | Promise<void>>;
  peer: ExitPeer;
  close(behavior: QuitChoice): void | Promise<void>;
}) {
  let dialog: "quit" | "settings" | null = null;
  let pending = false;
  let remember = false;
  let choice: QuitChoice = null;
  let error = "";
  let disposed = false;
  const actions = { ...options.actions };
  const invalidate = () => source.updateState((revision) => revision + 1);
  async function run(operation: () => Promise<void>) {
    if (disposed || pending) return;
    pending = true;
    error = "";
    invalidate();
    try {
      await operation();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      pending = false;
      if (!disposed) invalidate();
    }
  }
  async function finish(behavior: Exclude<QuitChoice, null>) {
    if (remember) await options.peer.remember(behavior);
    await options.peer.quit(behavior);
    await options.close(behavior);
  }
  function requestQuit() {
    if (dialog || pending || disposed) return;
    return run(async () => {
      const state = await options.peer.state();
      choice = state.choice;
      if (!state.active) await options.close(null);
      else if (choice !== null) await finish(choice);
      else {
        remember = false;
        dialog = "quit";
      }
    });
  }
  const hostActions: typeof actions = {
    "host.quit": requestQuit,
    "host.quit.settings": () =>
      run(async () => {
        choice = (await options.peer.state()).choice;
        dialog = "settings";
      }),
    "host.quit.remember": () => {
      if (dialog === "quit" && !pending) {
        remember = !remember;
        invalidate();
      }
    },
    "host.quit.background": () => (dialog === "quit" ? run(() => finish("continue")) : undefined),
    "host.quit.stop": () => (dialog === "quit" ? run(() => finish("stop")) : undefined),
    "host.quit.cancel": () => {
      if (!pending) {
        dialog = null;
        error = "";
        invalidate();
      }
    },
    ...Object.fromEntries(
      ([null, "continue", "stop"] as const).map((value) => [
        `host.quit.preference.${value ?? "ask"}`,
        () =>
          dialog === "settings"
            ? run(async () => {
                await options.peer.remember(value);
                choice = value;
              })
            : undefined,
      ]),
    ),
  };
  const source = createAppSource({
    initialState: 0,
    render: (_revision, context) => {
      const columns = context?.viewport?.columns ?? 80;
      const rows = context?.viewport?.rows ?? 24;
      // Wide terminals overlay the quit controls on the top row's right edge, like a title bar.
      const overlayChrome = columns >= 80;
      const content = dialog
        ? null
        : options.source.render(options.source.getSnapshot(), {
            ...context,
            viewport: { columns, rows: overlayChrome ? rows : Math.max(1, rows - 1) },
          });
      for (const id of Object.keys(actions)) Reflect.deleteProperty(actions, id);
      Object.assign(actions, dialog ? {} : options.actions, hostActions);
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
      return resolveViewportTree(
        <Stack direction="column" className="col w-full h-full">
          {dialog ? (
            <Dialog
              label={dialog === "quit" ? "Quit with work running?" : "Quit settings"}
              open
              columns={columns}
              close={null}
              dismissible={!pending}
              closeOnEscape={!pending}
              closeOnOutsideClick={false}
              closeCommandId={dialog === "quit" ? "host.quit.stop" : "host.quit.cancel"}
              className="col gap-0 p-1 bg-surface"
            >
              {dialog === "quit" ? (
                <>
                  <Text text="Quit with work running?" />
                  <Text text="Active or queued work remains. Choose what happens when this UI closes." />
                  <Button
                    label="Keep running in background"
                    commandId="host.quit.background"
                    disabled={pending}
                  />
                  <Button label="Stop and quit" commandId="host.quit.stop" disabled={pending} />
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
                label={dialog === "quit" ? "Cancel" : "Close settings"}
                commandId="host.quit.cancel"
                disabled={pending}
              />
              {pending ? <Text text="Waiting for runtime confirmation…" /> : null}
              {error ? <Text text={error} /> : null}
            </Dialog>
          ) : (
            <>
              <Stack
                direction="column"
                className="overflow-clip"
                style={{
                  layout: {
                    height: { kind: "cells", value: overlayChrome ? rows : Math.max(1, rows - 1) },
                  },
                }}
              >
                {content}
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
            </>
          )}
        </Stack>,
        { viewport: { columns, rows } },
      );
    },
  });
  const unsubscribe = options.source.subscribe(invalidate);
  Object.assign(actions, hostActions);
  return {
    source,
    actions,
    requestQuit,
    dispose() {
      disposed = true;
      unsubscribe();
      source.dispose();
    },
  };
}
