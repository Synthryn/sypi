import type { QuestionAnswer, QuestionRequestSnapshot } from "./question.ts";

export function questionCustomActionId(
  request: QuestionRequestSnapshot,
  questionIndex: number,
): string {
  return `question:${request.id}:custom:${request.instanceToken}:${String(questionIndex)}`;
}

export function questionCustomInputActionId(
  request: QuestionRequestSnapshot,
  questionIndex: number,
): string {
  return `question:${request.id}:custom-input:${request.instanceToken}:${String(questionIndex)}`;
}

export function questionCustomInputCancelActionId(
  request: QuestionRequestSnapshot,
  questionIndex: number,
): string {
  return `question:${request.id}:custom-input-cancel:${request.instanceToken}:${String(questionIndex)}`;
}

export function customInputKey(id: string, instanceToken: string, questionIndex: number): string {
  return `${id}\u0000${instanceToken}\u0000${String(questionIndex)}`;
}

export function draftAnswersForRequest(
  request: QuestionRequestSnapshot,
  draft: readonly QuestionAnswer[] | undefined,
): QuestionAnswer[] {
  const answers: QuestionAnswer[] = request.questions.map(() => []);
  if (draft === undefined) return answers;
  for (let index = 0; index < Math.min(answers.length, draft.length); index += 1) {
    const answer = draft[index];
    if (answer !== undefined) answers[index] = [...answer];
  }
  return answers;
}

export function isBoundedQuestionText(value: string, maximumLength: number): boolean {
  return value.length <= maximumLength && value.trim().length > 0 && !/\p{C}/u.test(value);
}

export function freezeQuestionAnswers(
  answers: readonly QuestionAnswer[],
): readonly QuestionAnswer[] {
  return Object.freeze(answers.map((answer) => Object.freeze([...answer])));
}

export function emptyQuestionAnswers(request: QuestionRequestSnapshot): readonly QuestionAnswer[] {
  return Object.freeze(request.questions.map(() => Object.freeze([])));
}

export function defaultQuestionInstanceToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `question-${globalThis.crypto.randomUUID()}`;
  }
  return `question-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
