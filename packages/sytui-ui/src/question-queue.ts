import {
  questionActionId,
  questionCustomActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
  questionOptionActionId,
  type QuestionAnswer,
  type QuestionHistoryEntry,
  type QuestionPromptSnapshot,
  type QuestionQueueController,
  type QuestionRequest,
  type QuestionRequestSnapshot,
  type TextInputController,
} from "@sytui/controllers";
import {
  View as NativeView,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { truncateToCells } from "@sytui/core";

import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "./component-utils.ts";
import { Button, Input, Text } from "./controls.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { FailureState, LoadingState, EmptyState } from "./states.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_QUESTION_QUEUE_COLUMNS = 80;
export const MAX_QUESTION_QUEUE_COLUMNS = 32_768;
export const MAX_QUESTION_QUEUE_VISIBLE = 256;
export const MAX_QUESTION_QUEUE_HISTORY = 256;
export const MAX_QUESTION_QUEUE_TEXT_LENGTH = 8_192;

export interface QuestionQueueProps extends UICommonProps {
  readonly controller?: QuestionQueueController;
  readonly pending?: readonly QuestionRequest[];
  readonly history?: readonly QuestionHistoryEntry[];
  readonly label?: string;
  readonly emptyLabel?: string;
  readonly loading?: boolean;
  readonly error?: string;
  readonly maxVisible?: number;
  readonly maxHistoryVisible?: number;
  readonly showHistory?: boolean;
  readonly selectCommandId?: string;
  readonly customCommandId?: string;
  readonly replyCommandId?: string;
  readonly cancelCommandId?: string;
  readonly expireCommandId?: string;
  readonly columns?: number;
}

/** A bounded, keyboard- and pointer-accessible queue of structured questions. */
export const QuestionQueue: CatalogueComponent<QuestionQueueProps> = (
  props: QuestionQueueProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => QuestionQueue(resolvedProps));
  }
  const {
    children,
    controller,
    pending: suppliedPending = [],
    history: suppliedHistory = [],
    label: sourceLabel = "questions",
    emptyLabel = "no pending questions",
    loading = false,
    error,
    maxVisible,
    maxHistoryVisible,
    showHistory = true,
    selectCommandId = "question.select",
    customCommandId = "question.custom",
    replyCommandId = "question.reply",
    cancelCommandId = "question.cancel",
    expireCommandId = "question.expire",
    columns,
    bindings,
    className,
    style,
    semantics,
    ...rest
  } = props;
  const snapshot = controller?.snapshot;
  const pending = snapshot?.pending ?? suppliedPending;
  const history = snapshot?.history ?? suppliedHistory;
  const visible = pending.slice(0, boundedMaximum(maxVisible, MAX_QUESTION_QUEUE_VISIBLE));
  const historyVisible = history.slice(
    -boundedMaximum(maxHistoryVisible, MAX_QUESTION_QUEUE_HISTORY),
  );
  const safeColumns = boundedColumns(columns);
  const safeLabel = boundedText(sourceLabel, "questions");
  const body = queueBody({
    cancelCommandId,
    columns: safeColumns,
    controller,
    customCommandId,
    emptyLabel,
    error,
    expireCommandId,
    history: historyVisible,
    drafts: snapshot?.drafts ?? [],
    label: safeLabel,
    loading,
    maxHistory: history.length,
    maxVisible: pending.length,
    ownerId: props.id,
    pending: visible,
    replyCommandId,
    selectCommandId,
    showHistory,
  });
  if (children !== undefined) body.push(...flattenChildren(children));
  return NativeView(
    cleanProps({
      ...rest,
      children: body,
      className,
      label: safeLabel,
      style: mergeInteraction(
        mergeLayout(style, { direction: "column", width: fraction(1), overflow: "clip" }),
        { disabled: style?.interaction?.disabled === true, focusable: false },
      ),
      semantics: withRole(
        withValue(
          {
            ...semantics,
            live: semantics?.live ?? (loading || error !== undefined ? "polite" : "off"),
          },
          error ?? (loading ? "loading" : `${String(pending.length)} pending questions`),
        ),
        "list",
        safeLabel,
      ),
      bindings: bindings ?? queueBindings(safeLabel),
    }),
  );
};

interface QueueBodyOptions {
  readonly cancelCommandId: string;
  readonly columns: number;
  readonly controller: QuestionQueueController | undefined;
  readonly customCommandId: string;
  readonly emptyLabel: string;
  readonly error: string | undefined;
  readonly expireCommandId: string;
  readonly history: readonly QuestionHistoryEntry[];
  readonly drafts: readonly {
    readonly id: string;
    readonly instanceToken: string;
    readonly answers: readonly QuestionAnswer[];
  }[];
  readonly label: string;
  readonly loading: boolean;
  readonly maxHistory: number;
  readonly maxVisible: number;
  readonly ownerId: UIKey | undefined;
  readonly pending: readonly (QuestionRequest | QuestionRequestSnapshot)[];
  readonly replyCommandId: string;
  readonly selectCommandId: string;
  readonly showHistory: boolean;
}

function queueBody(options: QueueBodyOptions): UIElement[] {
  if (options.loading)
    return [LoadingState({ label: `${options.label} loading`, message: "loading questions..." })];
  if (options.error !== undefined) {
    return [
      FailureState({
        label: `${options.label} error`,
        message: boundedText(options.error, "questions unavailable"),
      }),
    ];
  }
  const content: UIElement[] = [];
  if (options.pending.length === 0) content.push(EmptyState({ label: options.emptyLabel }));
  for (const [index, request] of options.pending.entries()) {
    content.push(
      requestRow({
        cancelCommandId: options.cancelCommandId,
        columns: options.columns,
        customCommandId: options.customCommandId,
        expireCommandId: options.expireCommandId,
        index,
        ownerId: options.ownerId,
        replyCommandId: options.replyCommandId,
        request,
        draftAnswers: options.drafts.find(
          (draft) => draft.id === request.id && draft.instanceToken === request.instanceToken,
        )?.answers,
        questionInputs: questionInputsForRequest(options.controller, request),
        selectCommandId: options.selectCommandId,
      }),
    );
  }
  if (options.maxVisible > options.pending.length) {
    content.push(
      Text({
        text: `+${String(options.maxVisible - options.pending.length)} more questions; increase maxVisible to review them`,
        tone: "muted",
      }),
    );
  }
  if (options.showHistory && options.history.length > 0) {
    content.push(Text({ text: "recent question history", tone: "muted" }));
    for (const [index, entry] of options.history.entries()) {
      content.push(historyRow(entry, index, options.columns, options.ownerId));
    }
    if (options.maxHistory > options.history.length) {
      content.push(
        Text({
          text: `+${String(options.maxHistory - options.history.length)} older history entries hidden`,
          tone: "muted",
        }),
      );
    }
  }
  return content;
}

interface RequestRowOptions {
  readonly cancelCommandId: string;
  readonly columns: number;
  readonly customCommandId: string;
  readonly expireCommandId: string;
  readonly index: number;
  readonly ownerId: UIKey | undefined;
  readonly replyCommandId: string;
  readonly request: QuestionRequest | QuestionRequestSnapshot;
  readonly draftAnswers: readonly QuestionAnswer[] | undefined;
  readonly questionInputs: readonly (TextInputController | undefined)[];
  readonly selectCommandId: string;
}

function requestRow(options: RequestRowOptions): UIElement {
  const request = snapshotRequest(options.request);
  const title = boundedText(
    request.title ?? request.questions[0]?.header ?? request.id,
    "question",
  );
  const children: UIElement[] = [
    Text({ text: truncateToCells(title, options.columns), tone: "accent" }),
  ];
  for (const [questionIndex, prompt] of request.questions.entries()) {
    children.push(
      promptView({
        columns: options.columns,
        customCommandId: options.customCommandId,
        ownerId: options.ownerId,
        prompt,
        customInput: options.questionInputs[questionIndex],
        selectedAnswers: options.draftAnswers?.[questionIndex] ?? [],
        questionIndex,
        request,
        selectCommandId: options.selectCommandId,
      }),
    );
  }
  children.push(
    Button({
      id: scopedNodeId(options.ownerId, "question-reply", request.id, options.index),
      label: "reply",
      commandId: options.replyCommandId,
      bindings: requestActionBindings(
        boundedActionId(questionActionId(request, "reply")),
        options.replyCommandId,
        `reply ${title}`,
        ["Enter"],
        "activate",
      ),
      children: Text({ text: "reply", tone: "success" }),
    }),
    Button({
      id: scopedNodeId(options.ownerId, "question-cancel", request.id, options.index),
      label: "cancel",
      commandId: options.cancelCommandId,
      bindings: requestActionBindings(
        boundedActionId(questionActionId(request, "cancel")),
        options.cancelCommandId,
        `cancel ${title}`,
        ["Escape"],
        "activate",
      ),
      children: Text({ text: "cancel", tone: "danger" }),
    }),
    Button({
      id: scopedNodeId(options.ownerId, "question-expire", request.id, options.index),
      label: "expire",
      commandId: options.expireCommandId,
      bindings: requestActionBindings(
        boundedActionId(questionActionId(request, "expire")),
        options.expireCommandId,
        `expire ${title}`,
        ["Control+E"],
        "activate",
      ),
      children: Text({ text: "expire", tone: "muted" }),
    }),
  );
  return scopedView(
    {
      children,
      label: title,
      semantics: { role: "listitem", name: title, value: request.instanceToken },
      style: { layout: { direction: "column", width: fraction(1), overflow: "clip" } },
    },
    options.ownerId,
    "question-request",
    request.id,
    options.index,
  );
}

interface PromptViewOptions {
  readonly columns: number;
  readonly customCommandId: string;
  readonly ownerId: UIKey | undefined;
  readonly prompt: QuestionPromptSnapshot;
  readonly customInput: TextInputController | undefined;
  readonly questionIndex: number;
  readonly request: QuestionRequestSnapshot;
  readonly selectedAnswers: QuestionAnswer;
  readonly selectCommandId: string;
}

function promptView(options: PromptViewOptions): UIElement {
  const { prompt } = options;
  const heading = `${prompt.header}: ${prompt.question}${prompt.multiple ? " (select all that apply)" : ""}`;
  const children: UIElement[] = [Text({ text: truncateToCells(heading, options.columns) })];
  for (const [optionIndex, option] of prompt.options.entries()) {
    const label = boundedText(option.label, "option");
    const recommended = option.recommended === true ? " (recommended)" : "";
    const description = option.description === undefined ? "" : ` — ${option.description}`;
    children.push(
      Button({
        id: scopedNodeId(
          options.ownerId,
          "question-option",
          `${options.request.id}-${String(options.questionIndex)}-${String(optionIndex)}`,
          optionIndex,
        ),
        label,
        commandId: options.selectCommandId,
        bindings: requestActionBindings(
          boundedActionId(
            questionOptionActionId(options.request, options.questionIndex, optionIndex),
          ),
          options.selectCommandId,
          `select ${label}`,
          ["Enter", " "],
          "activate",
        ),
        children: Text({
          text: truncateToCells(
            `${prompt.multiple ? (options.selectedAnswers.includes(label) ? "[x] " : "[ ] ") : ""}${label}${recommended}${description}`,
            options.columns,
          ),
        }),
      }),
    );
  }
  if (prompt.custom) {
    children.push(
      Button({
        id: scopedNodeId(
          options.ownerId,
          "question-custom",
          options.request.id,
          options.questionIndex,
        ),
        label: "type a custom answer",
        commandId: options.customCommandId,
        bindings: requestActionBindings(
          boundedActionId(questionCustomActionId(options.request, options.questionIndex)),
          options.customCommandId,
          "type a custom answer",
          ["Enter"],
          "activate",
        ),
        children: Text({ text: "type a custom answer", tone: "muted" }),
      }),
      Input({
        label: `custom answer for ${prompt.header}`,
        placeholder: "type your own answer",
        controller: options.customInput,
        bindings: customInputBindings(
          options.request,
          options.questionIndex,
          options.customCommandId,
        ),
      }),
    );
  }
  return NativeView(
    cleanProps({
      children,
      label: prompt.header,
      style: { layout: { direction: "column", width: fraction(1), overflow: "clip" } },
      semantics: { role: "region", name: prompt.header, value: prompt.question },
    }),
  );
}

function questionInputsForRequest(
  controller: QuestionQueueController | undefined,
  request: QuestionRequest | QuestionRequestSnapshot,
): readonly (TextInputController | undefined)[] {
  const snapshot = snapshotRequest(request);
  if (controller === undefined || request.instanceToken === undefined) {
    return Object.freeze(snapshot.questions.map(() => undefined));
  }
  return Object.freeze(
    snapshot.questions.map((_prompt, questionIndex) =>
      controller.customInput(snapshot.id, snapshot.instanceToken, questionIndex),
    ),
  );
}

function customInputBindings(
  request: QuestionRequestSnapshot,
  questionIndex: number,
  customCommandId: string,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId: "input.focus",
      title: "focus custom answer",
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([{ gesture: "drag", button: "primary" }]),
    }),
    createActionBinding({
      actionId: boundedActionId(questionCustomInputActionId(request, questionIndex)),
      commandId: customCommandId,
      title: "submit custom answer",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Enter"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      actionId: boundedActionId(questionCustomInputCancelActionId(request, questionIndex)),
      commandId: "question.cancel",
      title: "cancel custom answer",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([]),
    }),
  ]);
}

function historyRow(
  entry: QuestionHistoryEntry,
  index: number,
  columns: number,
  ownerId: UIKey | undefined,
): UIElement {
  const title = boundedText(entry.title ?? entry.questions[0]?.header ?? entry.id, "question");
  const answers = entry.answers.map((answer) => answer.join(", ") || "unanswered").join(" · ");
  return scopedView(
    {
      children: Text({
        text: truncateToCells(`${title} · ${entry.resolution}: ${answers}`, columns),
        tone: entry.resolution === "replied" ? "muted" : "danger",
      }),
      label: title,
      semantics: { role: "listitem", name: title, value: entry.resolution },
      style: { layout: { direction: "row", width: fraction(1), overflow: "clip" } },
    },
    ownerId,
    "question-history",
    entry.id,
    index,
  );
}

function requestActionBindings(
  actionId: UIKey,
  commandId: string,
  title: string,
  keys: readonly string[],
  pointerGesture: "activate" | "context",
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      actionId,
      commandId,
      title,
      keyboardRoutes: Object.freeze(
        keys.map((key) => Object.freeze({ keys: Object.freeze([key]) })),
      ),
      pointerRoutes: Object.freeze([
        Object.freeze({
          gesture: pointerGesture,
          button: pointerGesture === "context" ? "secondary" : "primary",
        }),
      ]),
    }),
  ]);
}

function queueBindings(label: string): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId: "question.scroll",
      title: `scroll ${label}`,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([{ gesture: "scroll", button: null }]),
    }),
  ]);
}

function snapshotRequest(
  request: QuestionRequest | QuestionRequestSnapshot,
): QuestionRequestSnapshot {
  const token = request.instanceToken ?? `question-view-${request.id}`;
  return {
    ...request,
    instanceToken: token,
    questions: request.questions.map((prompt) => ({
      ...prompt,
      header: prompt.header ?? prompt.question,
      multiple: prompt.multiple === true,
      custom: prompt.custom !== false,
      options: prompt.options.map((option) => ({ ...option })),
    })),
  };
}

function boundedMaximum(value: number | undefined, maximum: number): number {
  if (value === undefined || !Number.isSafeInteger(value)) return maximum;
  return Math.max(1, Math.min(maximum, value));
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_QUESTION_QUEUE_COLUMNS;
  return Math.max(1, Math.min(MAX_QUESTION_QUEUE_COLUMNS, value));
}

function boundedText(value: string, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return normalized.length <= MAX_QUESTION_QUEUE_TEXT_LENGTH
    ? normalized
    : normalized.slice(0, MAX_QUESTION_QUEUE_TEXT_LENGTH);
}

function flattenChildren(children: unknown): UIElement[] {
  if (children === undefined || children === null || typeof children === "boolean") return [];
  if (Array.isArray(children)) return children.flatMap((child) => flattenChildren(child));
  if (isUIElement(children)) return [children];
  if (
    typeof children === "string" ||
    typeof children === "number" ||
    typeof children === "bigint"
  ) {
    return [Text({ text: String(children) })];
  }
  return [];
}

function isUIElement(value: unknown): value is UIElement {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as {
    readonly kind?: unknown;
    readonly key?: unknown;
    readonly children?: unknown;
    readonly props?: unknown;
  };
  return (
    typeof record.kind === "string" &&
    (typeof record.key === "string" || record.key === null) &&
    Array.isArray(record.children) &&
    typeof record.props === "object" &&
    record.props !== null
  );
}

function boundedActionId(value: string): string {
  if (value.length <= 128) return value;
  if (/^(?:0|[1-9][0-9]*)$/u.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}
