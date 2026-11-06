/** @jsxImportSource @sytui/react */
import { Button, Editor, Stack, Text, useSyncExternalStore } from "@sytui/react";
import { createPresentationStore } from "../presentation/react-store.ts";
import { createComposerState, type MultilineComposerOptions } from "./state.ts";
import { COMPACT_ROW_BUTTON } from "../presentation/one-row-button.ts";

export function createMinimalComposer(options: MultilineComposerOptions) {
  const model = createComposerState(options);
  const store = createPresentationStore();
  let disposed = false;
  const subscribe = (notify: () => void) => options.controller.subscribe(notify);
  const getSnapshot = () => options.controller.snapshot;
  function Composer() {
    useSyncExternalStore(subscribe, getSnapshot);
    useSyncExternalStore(store.subscribe, store.getSnapshot);
    const { state, idleSubmitHint, characterCount, largeDraft, expanded, height, submitKey } =
      model.read();
    const hint =
      state.message ??
      (largeDraft && !expanded
        ? idleSubmitHint === undefined
          ? "Draft preserved; expand to edit"
          : `Draft preserved; ${idleSubmitHint}`
        : // Enter is the default; only a changed key needs saying.
          submitKey === "control-enter"
          ? (idleSubmitHint ?? "")
          : "");
    const send = (
      <Button
        commandId="message.submit"
        label="send"
        variant="ghost"
        className="border-0 rounded-none fg-muted"
        disabled={state.disabled}
        style={{
          layout: { ...COMPACT_ROW_BUTTON.style.layout },
          ...(state.submitColors === undefined ? {} : { paint: state.submitColors }),
        }}
        {...(largeDraft && !expanded
          ? {
              bindings: [
                {
                  commandId: "message.submit",
                  disabled: state.disabled,
                  keyboardRoutes: [{ keys: ["Enter"] }, { keys: ["Control+Enter"] }],
                },
              ],
            }
          : {})}
      >
        send
      </Button>
    );
    return (
      <Stack direction="column" gap={0} label="Message draft">
        <Stack direction="row" gap={1} className="row">
          <Stack direction="column" gap={0} className="col grow w-full min-w-0">
            {largeDraft && !expanded ? (
              <Button
                {...(options.editorId === undefined ? {} : { id: options.editorId })}
                commandId="message.expand"
                label="Expand message draft"
                bindings={[
                  {
                    commandId: "message.expand",
                    keyboardRoutes: [{ keys: ["Enter"] }, { keys: ["F4"] }],
                  },
                ]}
              >{`${characterCount} characters — expand draft (F4)`}</Button>
            ) : (
              <Editor
                {...(options.editorId === undefined ? {} : { id: options.editorId })}
                controller={options.controller}
                cursor={options.controller.snapshot.cursor}
                label="Message input"
                placeholder="Ask a follow-up…"
                style={{
                  layout: {
                    width: { kind: "percent", basisPoints: 10_000 },
                    minWidth: 0,
                  },
                }}
                status={state.status}
                {...(state.message === undefined ? {} : { statusMessage: state.message })}
                height={height}
                bindings={[
                  {
                    commandId: "message.submit",
                    disabled: state.disabled,
                    keyboardRoutes:
                      submitKey === "control-enter"
                        ? [{ keys: ["Control+Enter"] }]
                        : [{ keys: ["Enter"] }, { keys: ["Control+Enter"] }],
                    pointerRoutes: [],
                  },
                ]}
              />
            )}
          </Stack>
          {send}
        </Stack>
        {largeDraft && expanded ? (
          <Button
            commandId="message.collapse"
            label="Collapse message draft"
            bindings={[
              {
                commandId: "message.collapse",
                keyboardRoutes: [{ keys: ["Enter"] }, { keys: ["F4"] }],
              },
            ]}
          >
            Collapse draft (F4)
          </Button>
        ) : null}
        {hint === "" ? null : <Text className="fg-muted" text={hint} />}
      </Stack>
    );
  }
  const submit = () => {
    if (!disposed) options.submit();
  };
  return {
    subscribe: store.subscribe,
    Component: Composer,
    actions: {
      "message.submit": submit,
      "message.expand": () => {
        if (!disposed) {
          model.expand(true);
          store.invalidate();
        }
      },
      "message.collapse": () => {
        if (!disposed) {
          model.expand(false);
          store.invalidate();
        }
      },
    },
    submit,
    update(): void {
      if (!disposed) store.invalidate();
    },
    dispose(): void {
      if (!disposed) {
        disposed = true;
        store.dispose();
      }
    },
  };
}
