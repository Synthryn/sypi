/** @jsxImportSource @sytui/react */

import { Button, Chip, Editor, GlyphIcon, Stack, Text } from "@sytui/react";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { createReactView } from "../presentation/react-bridge.tsx";
import { createComposerState, type MultilineComposerOptions } from "./state.ts";
export type { MultilineComposerOptions } from "./state.ts";

/** Below this many rows the editor row gives up its vertical padding so the draft stays visible. */
const SCARCE_ROWS = 20;

/** A one-row ghost button sized to its text. */
function footerButton(text: string) {
  return {
    ...ONE_ROW_BUTTON,
    style: {
      layout: {
        ...ONE_ROW_BUTTON.style.layout,
        width: { kind: "cells" as const, value: Array.from(text).length + 2 },
      },
    },
  };
}

export function createMultilineComposer(options: MultilineComposerOptions) {
  const model = createComposerState(options);
  let disposed = false;

  const source = createReactView({
    initialState: 0,
    controllers: { draft: options.controller },
    render: (_state, context) => {
      const { state, idleSubmitHint, characterCount, largeDraft, expanded, height, submitKey } =
        model.read();
      if (largeDraft && !expanded) {
        return (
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
          </Stack>
        );
      }
      return (
        <Stack direction="column" gap={0} className="col w-full px-1" label="Message draft">
          {state.attachments === undefined || state.attachments.length === 0 ? null : (
            <Stack direction="row" gap={1} className="row w-full overflow-clip">
              {state.attachments.map((attachment) => (
                <Chip
                  key={attachment.label}
                  label={attachment.label}
                  {...(attachment.removeCommandId === undefined
                    ? {}
                    : { removeCommandId: attachment.removeCommandId })}
                />
              ))}
            </Stack>
          )}
          <Stack
            direction="row"
            gap={0}
            className={`row w-full${context.viewport.rows < SCARCE_ROWS ? "" : " py-1"}`}
          >
            <Editor
              {...(options.editorId === undefined ? {} : { id: options.editorId })}
              controller={options.controller}
              cursor={options.controller.snapshot.cursor}
              label="Message input"
              placeholder="Ask SyPi…"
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
          </Stack>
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
            {state.context === undefined ? null : (
              <Button
                commandId={state.context.commandId}
                label="Add context"
                variant="ghost"
                className="border-0 rounded-none fg-muted"
                disabled={state.context.disabled === true}
                {...footerButton("+ Context")}
              >
                + Context
              </Button>
            )}
            {state.model === undefined ? null : (
              <>
                {state.context === undefined ? null : <Text className="fg-muted" text="│" />}
                <Button
                  commandId={state.model.commandId}
                  label={`Model ${state.model.label}`}
                  variant="ghost"
                  className="border-0 rounded-none"
                  disabled={state.model.disabled === true}
                  {...footerButton(`${state.model.label} ▾`)}
                >
                  {`${state.model.label} ▾`}
                </Button>
              </>
            )}
            <Text
              className="min-w-0 truncate fg-muted text-right"
              style={{ layout: { width: { kind: "fraction", weight: 1 }, minWidth: 0 } }}
              text={state.message ?? idleSubmitHint ?? ""}
            />
            <Button
              commandId="message.submit"
              label="send"
              disabled={state.disabled}
              className="bold rounded-none"
              variant="primary"
              style={{
                layout: {
                  width: { kind: "cells", value: 12 },
                  height: { kind: "cells", value: 1 },
                  padding: 0,
                },
                ...(state.submitColors === undefined ? {} : { paint: state.submitColors }),
              }}
            >
              <GlyphIcon
                name="arrow-right"
                fallback=">"
                label="send"
                className="fg-text"
                {...(state.submitColors === undefined
                  ? {}
                  : {
                      style: {
                        paint: { foreground: state.submitColors.foreground },
                      },
                    })}
              />
              {" Send "}
            </Button>
          </Stack>
        </Stack>
      );
    },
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
