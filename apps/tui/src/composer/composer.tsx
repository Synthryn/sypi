/** @jsxImportSource @sytui/react */

import { createAppSource, createControllerSource } from "sytui";
import { Button, Editor, Stack, Text } from "@sytui/react";
import { renderReactLayout } from "../presentation/react-compat.ts";
import { createComposerState, type MultilineComposerOptions } from "./state.ts";
export type { MultilineComposerOptions } from "./state.ts";

export function createMultilineComposer(options: MultilineComposerOptions) {
  const model = createComposerState(options);
  let disposed = false;

  const appSource = createAppSource({
    initialState: 0,
    render: (_revision) => {
      const { state, idleSubmitHint, characterCount, largeDraft, expanded, height, submitKey } =
        model.read();
      if (largeDraft && !expanded) {
        return renderReactLayout(
          <Stack direction="column" gap={0} label="Message draft">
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
            >
              {`${characterCount} characters — expand draft (F4)`}
            </Button>
            <Button
              commandId="message.submit"
              label="send"
              disabled={state.disabled}
              {...(state.submitColors === undefined
                ? {}
                : { style: { paint: state.submitColors } })}
              bindings={[
                {
                  commandId: "message.submit",
                  disabled: state.disabled,
                  keyboardRoutes: [{ keys: ["Enter"] }, { keys: ["Control+Enter"] }],
                },
              ]}
            >
              send
            </Button>
            <Text
              text={
                state.message ??
                (idleSubmitHint === undefined
                  ? "Draft preserved; expand to edit"
                  : `Draft preserved; ${idleSubmitHint}`)
              }
            />
          </Stack>,
          {},
        );
      }
      return renderReactLayout(
        <Stack direction="column" gap={0} label="Message draft">
          <Editor
            {...(options.editorId === undefined ? {} : { id: options.editorId })}
            controller={options.controller}
            cursor={options.controller.snapshot.cursor}
            label="Message input"
            placeholder="Message this session"
            style={{ layout: { width: { kind: "percent", basisPoints: 10_000 }, minWidth: 0 } }}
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
          {largeDraft ? (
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
          <Stack direction="row" gap={1} className="row items-center w-full">
            <Text className="grow fg-muted truncate" text={state.message ?? idleSubmitHint ?? ""} />
            <Button
              commandId="message.submit"
              label="send"
              disabled={state.disabled}
              className="bold"
              style={{
                layout: {
                  width: { kind: "cells", value: 8 },
                  height: { kind: "cells", value: 1 },
                  padding: 0,
                },
                ...(state.submitColors === undefined ? {} : { paint: state.submitColors }),
              }}
            >
              send
            </Button>
          </Stack>
        </Stack>,
        {},
      );
    },
  });
  const source = createControllerSource({
    controllers: { draft: options.controller },
    source: appSource,
  });

  function update(): void {
    if (!disposed) source.invalidate();
  }

  function submit(): void {
    if (!disposed) options.submit();
  }

  return {
    source,
    actions: {
      "message.submit": submit,
      "message.expand": (): void => {
        if (disposed) return;
        model.expand(true);
        source.invalidate();
      },
      "message.collapse": (): void => {
        if (disposed) return;
        model.expand(false);
        source.invalidate();
      },
    },
    update,
    submit,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      source.dispose();
    },
  };
}
