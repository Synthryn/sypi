import {
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerResult,
} from "./shared.ts";
import type { ApprovalRequest, ApprovalRisk } from "./approval.ts";
import type {
  QuestionAnswer,
  QuestionOption,
  QuestionPromptSnapshot,
  QuestionRequest,
  QuestionRequestSnapshot,
} from "./question.ts";

export interface ApprovalValidationLimits {
  readonly id: number;
  readonly text: number;
}

export interface QuestionValidationLimits {
  readonly id: number;
  readonly token: number;
  readonly text: number;
  readonly header: number;
  readonly count: number;
  readonly minimumOptions: number;
  readonly maximumOptions: number;
  readonly maximumAnswers: number;
}

export interface InstanceTokenOptions {
  readonly prefix: string;
  readonly seed: string | undefined;
  readonly generated: unknown;
  readonly namespace: string;
  readonly used: ReadonlySet<string>;
  readonly nextSequence: () => bigint;
  readonly maximumLength: number;
  readonly sequenceError: string;
  readonly uniquenessError: string;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    const prototype = Reflect.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

export function isBoundedToken(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    !/\p{C}/u.test(value)
  );
}

export function canonicalActionId(value: string): string {
  if (/^(?:0|[1-9][0-9]*)$/u.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}

export function namespacedToken(
  prefix: string,
  generated: unknown,
  namespace: string,
  sequence: bigint,
  maximumLength: number,
  sequenceError: string,
): string {
  const marker = `${prefix}-${namespace}-${sequence.toString(36)}`;
  if (marker.length >= maximumLength) throw new ControllerInputError(sequenceError);
  const source = isBoundedToken(generated, maximumLength) ? generated : "generated";
  const sourceLength = Math.max(1, maximumLength - marker.length - 1);
  return `${source.slice(0, sourceLength)}-${marker}`;
}

export function mintInstanceToken(options: InstanceTokenOptions): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const token = namespacedToken(
      options.prefix,
      options.generated,
      options.namespace,
      options.nextSequence(),
      options.maximumLength,
      options.sequenceError,
    );
    if (token !== options.seed && !options.used.has(token)) return token;
  }
  throw new ControllerInputError(options.uniquenessError);
}

export function normalizeApprovalRequest(
  request: ApprovalRequest,
  limits: ApprovalValidationLimits,
): ControllerResult<ApprovalRequest> {
  try {
    if (!isPlainRecord(request)) return malformedApprovalRequest();
    const id = request.id;
    const title = request.title;
    const description = request.description;
    const risk = request.risk;
    const tool = request.tool;
    const details = request.details;
    const instanceToken = request.instanceToken;
    if (
      !isRequiredBoundedText(id, limits.id) ||
      !isRequiredBoundedText(title, limits.text) ||
      !isOptionalBoundedText(description, limits.text) ||
      !isRequiredBoundedText(tool, limits.text) ||
      !isOptionalBoundedText(details, limits.text) ||
      (instanceToken !== undefined && !isBoundedToken(instanceToken, limits.id)) ||
      (risk !== undefined && (typeof risk !== "string" || !isApprovalRisk(risk)))
    ) {
      return malformedApprovalRequest();
    }
    return success(
      Object.freeze({
        id,
        title,
        ...(description === undefined ? {} : { description }),
        ...(risk === undefined ? {} : { risk }),
        ...(tool === undefined ? {} : { tool }),
        ...(details === undefined ? {} : { details }),
        ...(instanceToken === undefined ? {} : { instanceToken }),
      }),
    );
  } catch {
    return malformedApprovalRequest();
  }
}

export function normalizeQuestionRequest(
  request: QuestionRequest,
  limits: QuestionValidationLimits,
): ControllerResult<QuestionRequest> {
  try {
    if (!isPlainRecord(request)) return malformedQuestionRequest();
    const id = request.id;
    const title = request.title;
    const instanceToken = request.instanceToken;
    const questions = request.questions;
    if (
      !isRequiredBoundedText(id, limits.id) ||
      (title !== undefined && !isRequiredBoundedText(title, limits.text)) ||
      (instanceToken !== undefined && !isBoundedToken(instanceToken, limits.token)) ||
      !Array.isArray(questions) ||
      questions.length < 1 ||
      questions.length > limits.count
    ) {
      return malformedQuestionRequest();
    }
    const normalizedQuestions = questions.map((prompt) => normalizeQuestionPrompt(prompt, limits));
    return success(
      Object.freeze({
        id,
        ...(title === undefined ? {} : { title }),
        questions: Object.freeze(normalizedQuestions),
        ...(instanceToken === undefined ? {} : { instanceToken }),
      }),
    );
  } catch (cause: unknown) {
    return failure(
      invalidInput("question.request", describeCause(cause), "bounded question request fields"),
    );
  }
}

export function normalizeQuestionPrompt(
  prompt: unknown,
  limits: QuestionValidationLimits,
): QuestionPromptSnapshot {
  if (!isPlainRecord(prompt)) throw new Error("question prompt must be an object");
  const question = prompt.question;
  const header = prompt.header;
  const multiple = prompt.multiple;
  const custom = prompt.custom;
  const options = prompt.options;
  if (
    !isRequiredBoundedText(question, limits.text) ||
    (header !== undefined && !isRequiredBoundedText(header, limits.header)) ||
    (multiple !== undefined && typeof multiple !== "boolean") ||
    (custom !== undefined && typeof custom !== "boolean") ||
    !Array.isArray(options) ||
    options.length < limits.minimumOptions ||
    options.length > limits.maximumOptions
  ) {
    throw new Error("question prompts must contain bounded fields and options");
  }
  const normalizedOptions = options.map((option) => normalizeQuestionOption(option, limits));
  const labels = new Set<string>();
  let recommended = 0;
  for (const option of normalizedOptions) {
    if (labels.has(option.label)) throw new Error("question option labels must be unique");
    labels.add(option.label);
    if (option.recommended === true) recommended += 1;
  }
  if (recommended > 1) throw new Error("question prompts allow one recommended option");
  return Object.freeze({
    question,
    header: header ?? question.slice(0, limits.header),
    options: Object.freeze(normalizedOptions),
    multiple: multiple === true,
    custom: custom !== false,
  });
}

function normalizeQuestionOption(
  option: unknown,
  limits: QuestionValidationLimits,
): QuestionOption {
  if (!isPlainRecord(option)) throw new Error("question options must be objects");
  const label = option.label;
  const description = option.description;
  const recommended = option.recommended;
  if (
    !isRequiredBoundedText(label, limits.text) ||
    !isOptionalBoundedText(description, limits.text) ||
    (recommended !== undefined && typeof recommended !== "boolean")
  ) {
    throw new Error("question options must contain bounded fields");
  }
  return Object.freeze({
    label,
    ...(description === undefined ? {} : { description }),
    ...(recommended === undefined ? {} : { recommended }),
  });
}

export function normalizeQuestionAnswers(
  request: QuestionRequestSnapshot,
  answers: readonly QuestionAnswer[],
  limits: QuestionValidationLimits,
): ControllerResult<readonly QuestionAnswer[]> {
  try {
    if (!Array.isArray(answers) || answers.length !== request.questions.length) {
      return failure(
        invalidInput("question.reply", "answer count", "one answer list per question prompt"),
      );
    }
    const normalized: QuestionAnswer[] = [];
    for (let index = 0; index < request.questions.length; index += 1) {
      const prompt = request.questions[index];
      const answerValue: unknown = (answers as readonly unknown[])[index];
      const answer = Array.isArray(answerValue) ? answerValue : undefined;
      if (prompt === undefined || !Array.isArray(answer)) {
        return failure(invalidInput("question.reply", "malformed", "bounded answer lists"));
      }
      if (answer.length > limits.maximumAnswers || (!prompt.multiple && answer.length > 1)) {
        return failure(invalidInput("question.reply", "answer count", "bounded prompt answers"));
      }
      const seen = new Set<string>();
      const values: string[] = [];
      for (const value of answer) {
        if (
          typeof value !== "string" ||
          value.trim().length === 0 ||
          value.length > limits.text ||
          seen.has(value)
        ) {
          return failure(invalidInput("question.reply", "malformed", "unique bounded answers"));
        }
        const option = prompt.options.some((candidate) => candidate.label === value);
        if (!option && !prompt.custom) {
          return failure(
            invalidInput("question.reply", value, "an option label or an enabled custom answer"),
          );
        }
        seen.add(value);
        values.push(value);
      }
      normalized.push(Object.freeze(values));
    }
    return success(Object.freeze(normalized));
  } catch (cause: unknown) {
    return failure(invalidInput("question.reply", describeCause(cause), "bounded answer lists"));
  }
}

function isRequiredBoundedText(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= maximumLength &&
    value.trim().length > 0 &&
    !/\p{C}/u.test(value)
  );
}

function isOptionalBoundedText(value: unknown, maximumLength: number): value is string | undefined {
  return (
    value === undefined ||
    (typeof value === "string" && value.length <= maximumLength && !/\p{C}/u.test(value))
  );
}

function isApprovalRisk(value: string): value is ApprovalRisk {
  return value === "low" || value === "medium" || value === "high" || value === "critical";
}

function malformedApprovalRequest(): ControllerResult<ApprovalRequest> {
  return failure(
    invalidInput("approval.request", "unbounded or malformed request", "bounded request fields"),
  );
}

function malformedQuestionRequest(): ControllerResult<QuestionRequest> {
  return failure(
    invalidInput("question.request", "unbounded or malformed request", "bounded question fields"),
  );
}
