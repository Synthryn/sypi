import type { TextInputController } from "sytui/ui";
import { wrapRowCount } from "../presentation/text-wrap.ts";

export interface MultilineComposerOptions {
  readonly controller: TextInputController;
  readonly editorId?: string;
  readonly submit: () => void;
  readonly submitKey?: "enter" | "control-enter";
  readonly getState: () => {
    readonly disabled: boolean;
    readonly status: "idle" | "error";
    readonly message?: string;
    readonly submitColors?: {
      readonly foreground: string;
      readonly background: string;
      readonly border: string;
    };
    /** Attached files; the card shows a chip each. Omitted when the runtime has none. */
    readonly attachments?: readonly { readonly label: string; readonly removeCommandId?: string }[];
    /** `+ Context` opens this command; omitted when the runtime has no way to add context. */
    readonly context?: { readonly commandId: string; readonly disabled?: boolean };
    /** The model dropdown: the current model's label and the command that changes it. */
    readonly model?: {
      readonly label: string;
      readonly commandId: string;
      readonly disabled?: boolean;
    };
  };
  readonly height?: number;
  readonly collapseThreshold?: number;
}

export function createComposerState(options: MultilineComposerOptions) {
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
  return {
    expand(value: boolean): void {
      expanded = value;
    },
    read() {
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
      const height =
        largeDraft && !expanded
          ? 1
          : maximumHeight === undefined
            ? draft.includes("\n")
              ? 2
              : 1
            : Math.min(
                maximumHeight,
                Math.max(1, wrapRowCount(draft, options.controller.snapshot.viewport.width)),
              );
      return { state, idleSubmitHint, characterCount, largeDraft, expanded, height, submitKey };
    },
  };
}
