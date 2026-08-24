import {
  ControllerSet,
  type Controller,
  type ControllerDispatch,
  type ControllerError,
  type ControllerResult,
  type ControllerSetMap,
  type ControllerSnapshot,
  MAX_QUESTION_ANSWERS,
  MAX_QUESTION_COUNT,
  MAX_QUESTION_TEXT_LENGTH,
  questionActionForId,
  questionActionId,
  questionCustomActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
  questionOptionActionId,
  type QuestionAnswer,
  type QuestionAction,
  type QuestionCommandInput,
  type QuestionQueueSnapshot,
} from "@sytui/controllers";
import type { UIActionContext, UIActionHandler } from "@sytui/jsx";
import { dispatchControllerAction, type ControllerActionOptions } from "./controllers.ts";

export { ControllerSet };

/** Stable public command IDs mapped to caller-owned controller names. */
export type ControllerActionMap<Controllers extends ControllerSetMap> = Readonly<
  Record<string, Extract<keyof Controllers, string>>
>;

export type ControllerSetActionMap<Controllers extends ControllerSetMap> =
  ControllerActionMap<Controllers>;

/** A registry handler that reports failed controller dispatches as action failures. */
export type ControllerSetActionHandler = UIActionHandler;

/** Payloads accepted when a registry action resolves a question request. */
export interface ControllerSetActionOptions extends ControllerActionOptions {
  /** One bounded answer list per question prompt. */
  readonly answers?: readonly QuestionAnswer[];
}

/** Supplies action payloads that are not present in a terminal input event. */
export type ControllerSetActionOptionsResolver = (
  context: UIActionContext,
) => ControllerSetActionOptions | undefined;

/**
 * Dispatches one public action through the named controller selected by its
 * command ID. The existing action-to-controller conversion is shared by
 * keyboard, pointer, and programmatic routes.
 */
export function dispatchControllerSetAction<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  actions: ControllerActionMap<Controllers>,
  context: UIActionContext,
  options?: ControllerSetActionOptions,
): ControllerResult<ControllerDispatch<ControllerSnapshot>> {
  const name = ownMappedControllerName(actions, context.commandId);
  if (name === undefined) {
    return failure(
      "controller-action.route",
      context.commandId,
      "a command ID mapped to a named controller",
      "map the public command ID before dispatching the action",
    );
  }
  const registeredController = controllerForName(set, name);
  if (registeredController === undefined) {
    return failure(
      "controller-action.controller",
      name,
      "a controller registered under the mapped name",
      "register the mapped controller before dispatching the action",
    );
  }
  const controller = controllerSetProxy(set, name, registeredController);
  try {
    const questionInput = questionQueueInput(registeredController.snapshot, context, options ?? {});
    if (questionInput !== undefined) {
      if ("code" in questionInput)
        return Object.freeze({ ok: false as const, error: questionInput });
      return set.dispatch(name, questionInput);
    }
    return dispatchControllerAction(controller, context, options);
  } catch {
    return failure(
      "controller-action.dispatch",
      context.commandId,
      "a controller that returns a typed dispatch result",
      "repair the mapped controller before dispatching the action",
    );
  }
}

/** Creates a registry-compatible handler without duplicating route plumbing. */
export function createControllerSetActionHandler<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  actions: ControllerActionMap<Controllers>,
  resolveOptions?: ControllerSetActionOptionsResolver,
): ControllerSetActionHandler {
  return (context) => {
    const result = dispatchControllerSetAction(
      set,
      actions,
      context,
      resolveOptions === undefined ? undefined : (resolveOptions(context) ?? {}),
    );
    if (!result.ok) throw new ControllerSetActionError(result.error);
  };
}

class ControllerSetActionError extends Error {
  readonly controllerError: ControllerError;

  constructor(error: ControllerError) {
    super(`controller action dispatch failed: ${error.code}`);
    this.name = "ControllerSetActionError";
    this.controllerError = error;
  }
}

function controllerSetProxy<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  name: string,
  registeredController: Controller<ControllerSnapshot>,
): Controller<ControllerSnapshot> {
  return {
    get snapshot() {
      return registeredController.snapshot;
    },
    get listenerFailure() {
      return set.listenerFailure;
    },
    subscribe: () => () => undefined,
    dispatch: (input) => set.dispatch(name, input),
    dispose: () => Object.freeze({ ok: true as const, value: null }),
  };
}

function failure(
  operation: string,
  received: string,
  expected: string,
  remedy: string,
): ControllerResult<never> {
  const error: ControllerError = Object.freeze({
    code: "controller-invalid-input",
    operation,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
    redacted: true,
  });
  return Object.freeze({ ok: false as const, error });
}

function ownMappedControllerName(actions: unknown, commandId: string): string | undefined {
  if ((typeof actions !== "object" && typeof actions !== "function") || actions === null) {
    return undefined;
  }
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(actions, commandId);
  } catch {
    return undefined;
  }
  if (descriptor === undefined || !("value" in descriptor)) return undefined;
  return typeof descriptor.value === "string" ? descriptor.value : undefined;
}

function controllerForName<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  name: string,
): Controller<ControllerSnapshot> | undefined {
  // The map-shaped view exposes the runtime lookup overload without weakening
  // the caller's concrete controller map or trusting a forged mapped name.
  const mapSet: ControllerSet = set;
  return mapSet.controller(name);
}

function questionQueueInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerSetActionOptions,
): QuestionCommandInput | ControllerError | undefined {
  if (!isQuestionQueueSnapshot(snapshot)) return undefined;
  const action = questionActionForContext(snapshot, context.actionId);
  if (action === undefined) return questionCustomInput(snapshot, context, options);

  const request = snapshot.pending.find((candidate) => candidate.id === action.id);
  if (request === undefined) return undefined;
  if (action.kind === "cancel" || action.kind === "expire") {
    if (options.answers !== undefined || options.text !== undefined) {
      return questionPayloadFailure("lifecycle action payload", "no question payload");
    }
    return {
      kind: "command",
      commandId: action.kind === "cancel" ? "question.cancel" : "question.expire",
      text: action.id,
      instanceToken: action.instanceToken,
    };
  }
  if (action.kind === "select") {
    const prompt =
      action.questionIndex === undefined ? undefined : request.questions[action.questionIndex];
    const option =
      prompt === undefined || action.optionIndex === undefined
        ? undefined
        : prompt.options[action.optionIndex];
    if (prompt === undefined || option === undefined) {
      return questionPayloadFailure("question option action", "an option from the current request");
    }
    if (options.text !== undefined) {
      return questionPayloadFailure("question option text", "answers or no text payload");
    }
    if (options.answers !== undefined) {
      return questionSelectionReplyInput(action, request, option.label, options.answers);
    }
    return {
      kind: "command",
      commandId: "question.select",
      text: action.id,
      instanceToken: action.instanceToken,
      questionIndex: action.questionIndex,
      optionIndex: action.optionIndex,
    };
  }
  if (options.answers !== undefined && options.text !== undefined) {
    return questionPayloadFailure("answers and text", "one question answer payload");
  }
  if (options.text !== undefined && !boundedQuestionText(options.text)) {
    return questionPayloadFailure("question text", "a non-empty bounded text answer");
  }
  const draft = snapshot.drafts.find(
    (candidate) => candidate.id === request.id && candidate.instanceToken === request.instanceToken,
  );
  const answers =
    options.answers ??
    (options.text === undefined
      ? (draft?.answers ?? emptyQuestionAnswers(request.questions.length))
      : textQuestionAnswers(request.questions.length, options.text));
  if (
    options.answers === undefined &&
    options.text === undefined &&
    answers.every((answer) => answer.length === 0)
  ) {
    return questionPayloadFailure(
      "empty question reply",
      "select or enter an answer before replying",
    );
  }
  return questionReplyInput(action.id, action.instanceToken, answers);
}

function questionCustomInput(
  snapshot: QuestionQueueSnapshot,
  context: UIActionContext,
  options: ControllerSetActionOptions,
): QuestionCommandInput | ControllerError | undefined {
  for (const request of snapshot.pending) {
    for (let questionIndex = 0; questionIndex < request.questions.length; questionIndex += 1) {
      const actionId = questionCustomActionId(request, questionIndex);
      const inputActionId = questionCustomInputActionId(request, questionIndex);
      const cancelInputActionId = questionCustomInputCancelActionId(request, questionIndex);
      const rawActionId = `question:${request.id}:custom:${request.instanceToken}:${String(questionIndex)}`;
      const rawInputActionId = `question:${request.id}:custom-input:${request.instanceToken}:${String(questionIndex)}`;
      const rawCancelInputActionId = `question:${request.id}:custom-input-cancel:${request.instanceToken}:${String(questionIndex)}`;
      const isCustomAction =
        matchesActionId(context.actionId, actionId) ||
        matchesActionId(context.actionId, rawActionId) ||
        matchesActionId(context.actionId, inputActionId) ||
        matchesActionId(context.actionId, rawInputActionId);
      const isCancelAction =
        matchesActionId(context.actionId, cancelInputActionId) ||
        matchesActionId(context.actionId, rawCancelInputActionId);
      if (!isCustomAction && !isCancelAction) continue;
      if (isCancelAction) {
        if (options.answers !== undefined || options.text !== undefined) {
          return questionPayloadFailure("custom cancel payload", "no question payload");
        }
        return {
          kind: "command",
          commandId: "question.cancel",
          text: request.id,
          instanceToken: request.instanceToken,
        };
      }
      if (options.answers !== undefined) {
        return questionPayloadFailure("custom action answers", "text for the selected prompt");
      }
      const draft = snapshot.drafts.find(
        (candidate) =>
          candidate.id === request.id && candidate.instanceToken === request.instanceToken,
      );
      const text = options.text ?? draft?.answers[questionIndex]?.[0];
      if (text === undefined) {
        return questionPayloadFailure("missing custom answer", "text for the selected prompt");
      }
      if (!boundedQuestionText(text)) {
        return questionPayloadFailure("question text", "a non-empty bounded text answer");
      }
      const prompt = request.questions[questionIndex];
      if (prompt === undefined || !prompt.custom) {
        return questionPayloadFailure("custom prompt", "a prompt accepting custom text");
      }
      const answers = draftQuestionAnswers(request.questions.length, draft?.answers);
      answers[questionIndex] = [text];
      return questionReplyInput(request.id, request.instanceToken, answers);
    }
  }
  return undefined;
}

function questionActionForContext(
  snapshot: QuestionQueueSnapshot,
  actionId: string,
): QuestionAction | undefined {
  const direct = questionActionForId(snapshot, actionId);
  if (direct !== undefined) return direct;
  for (const request of snapshot.pending) {
    const lifecycleKinds = ["reply", "cancel", "expire"] as const;
    for (const kind of lifecycleKinds) {
      const rawActionId = questionActionId(request, kind);
      if (matchesActionId(actionId, rawActionId)) return questionActionForId(snapshot, rawActionId);
    }
    for (let questionIndex = 0; questionIndex < request.questions.length; questionIndex += 1) {
      const prompt = request.questions[questionIndex];
      if (prompt === undefined) continue;
      for (let optionIndex = 0; optionIndex < prompt.options.length; optionIndex += 1) {
        const rawActionId = questionOptionActionId(request, questionIndex, optionIndex);
        if (matchesActionId(actionId, rawActionId))
          return questionActionForId(snapshot, rawActionId);
      }
    }
  }
  return undefined;
}

function matchesActionId(received: string, raw: string): boolean {
  return received === raw || received === canonicalIdentifier(raw);
}

function questionReplyInput(
  id: string,
  instanceToken: string,
  answers: readonly QuestionAnswer[],
): QuestionCommandInput | ControllerError {
  if (!boundedQuestionAnswers(answers)) {
    return questionPayloadFailure("question answers", "bounded answer lists");
  }
  return {
    kind: "command",
    commandId: "question.reply",
    text: id,
    instanceToken,
    answers: freezeQuestionAnswers(answers),
  };
}

function questionSelectionReplyInput(
  action: QuestionAction,
  request: QuestionQueueSnapshot["pending"][number],
  selectedLabel: string,
  answers: readonly QuestionAnswer[],
): QuestionCommandInput | ControllerError {
  if (answers.length !== request.questions.length) {
    return questionPayloadFailure(
      "question answers",
      "one bounded answer list per question prompt",
    );
  }
  if (!boundedQuestionAnswers(answers)) {
    return questionPayloadFailure("question answers", "bounded answer lists");
  }
  const selectedAnswers = answers[action.questionIndex ?? 0];
  if (selectedAnswers === undefined || !selectedAnswers.includes(selectedLabel)) {
    return questionPayloadFailure(
      "question option answer",
      "the selected option in its prompt answer list",
    );
  }
  return questionReplyInput(action.id, action.instanceToken, answers);
}

function textQuestionAnswers(
  count: number,
  text: string,
  questionIndex = 0,
): readonly QuestionAnswer[] {
  const answers = emptyQuestionAnswers(count);
  if (!boundedQuestionText(text) || questionIndex < 0 || questionIndex >= count) return answers;
  answers[questionIndex] = [text];
  return answers;
}

function draftQuestionAnswers(
  count: number,
  draft: readonly QuestionAnswer[] | undefined,
): QuestionAnswer[] {
  if (draft === undefined) return emptyQuestionAnswers(count);
  const answers = emptyQuestionAnswers(count);
  for (let index = 0; index < Math.min(count, draft.length); index += 1) {
    const answer = draft[index];
    if (answer !== undefined) answers[index] = [...answer];
  }
  return answers;
}

function emptyQuestionAnswers(count: number): QuestionAnswer[] {
  return Array.from({ length: Math.min(count, MAX_QUESTION_COUNT) }, () => []);
}

function boundedQuestionAnswers(answers: readonly QuestionAnswer[]): boolean {
  if (answers.length > MAX_QUESTION_COUNT) return false;
  for (const answer of answers as readonly unknown[]) {
    if (!isQuestionAnswer(answer) || answer.length > MAX_QUESTION_ANSWERS) return false;
    for (const value of answer) {
      if (!boundedQuestionText(value)) return false;
    }
  }
  return true;
}

function isQuestionAnswer(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  return value.every((entry: unknown) => typeof entry === "string");
}

function boundedQuestionText(value: string): boolean {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= MAX_QUESTION_TEXT_LENGTH
  );
}

function questionPayloadFailure(received: string, expected: string): ControllerError {
  return {
    code: "controller-invalid-input",
    operation: "controller-action.question",
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy: "dispatch a bounded question action payload",
    redacted: true,
  };
}

function freezeQuestionAnswers(answers: readonly QuestionAnswer[]): readonly QuestionAnswer[] {
  return Object.freeze(answers.map((answer) => Object.freeze([...answer])));
}

function isQuestionQueueSnapshot(snapshot: ControllerSnapshot): snapshot is QuestionQueueSnapshot {
  return "kind" in snapshot && snapshot.kind === "question-queue";
}

const UINT64_MAX = 18_446_744_073_709_551_615n;

function canonicalIdentifier(value: string): string {
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}
