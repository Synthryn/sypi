/** @jsxImportSource sytui */

import { createAppSource, createControllerSource } from "sytui";
import {
  Button,
  Editor,
  Stack,
  Text,
  createRichTextModel,
  wrapRichTextLines,
  type TextInputController,
} from "sytui/ui";

export interface MultilineComposerOptions {
  readonly controller: TextInputController;
  readonly submit: () => void;
  readonly submitKey?: "enter" | "control-enter";
  readonly getState: () => {
    readonly disabled: boolean;
    readonly status: "idle" | "error";
    readonly message?: string;
    readonly submitColors?: { readonly foreground: string; readonly background: string };
  };
  readonly height?: number;
  readonly collapseThreshold?: number;
}

export function createMultilineComposer(options: MultilineComposerOptions) {
  const { submitKey = "enter" } = options;
  if (submitKey !== "enter" && submitKey !== "control-enter") {
    throw new TypeError("submitKey must be 'enter' or 'control-enter'");
  }
  const maximumHeight =
    options.height === undefined || !Number.isFinite(options.height)
      ? undefined
      : Math.max(1, Math.trunc(options.height));
  const collapseThreshold =
    options.collapseThreshold === undefined || !Number.isFinite(options.collapseThreshold)
      ? 2_000
      : Math.max(1, Math.trunc(options.collapseThreshold));
  const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let countedDraft: string | undefined;
  let characterCount = 0;
  let expanded = false;
  let disposed = false;

  const appSource = createAppSource({
    initialState: 0,
    render: (_revision) => {
      const state = options.getState();
      const submitHint = submitKey === "control-enter" ? "Ctrl+Enter sends" : "Enter sends";
      const idleSubmitHint = state.status === "error" ? undefined : submitHint;
      const draft = options.controller.snapshot.value;
      if (draft !== countedDraft) {
        characterCount = 0;
        const segments = characters.segment(draft)[Symbol.iterator]();
        while (!segments.next().done) characterCount++;
        countedDraft = draft;
      }
      const largeDraft = characterCount >= collapseThreshold;
      if (!largeDraft) expanded = false;
      if (largeDraft && !expanded) {
        return (
          <Stack direction="column" gap={0} label="Message draft">
            <Button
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
      const height =
        maximumHeight === undefined
          ? draft.includes("\n")
            ? 2
            : 1
          : Math.min(
              maximumHeight,
              Math.max(
                1,
                wrapRichTextLines(
                  createRichTextModel([{ text: draft }]),
                  Math.max(1, options.controller.snapshot.viewport.width),
                ).length,
              ),
            );
      return (
        <Stack direction="column" gap={0} label="Message draft">
          <Editor
            controller={options.controller}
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
          <Button
            commandId="message.submit"
            label="send"
            disabled={state.disabled}
            {...(state.submitColors === undefined ? {} : { style: { paint: state.submitColors } })}
          >
            send
          </Button>
          <Text text={state.message ?? idleSubmitHint ?? ""} />
        </Stack>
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
        expanded = true;
        source.invalidate();
      },
      "message.collapse": (): void => {
        if (disposed) return;
        expanded = false;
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
