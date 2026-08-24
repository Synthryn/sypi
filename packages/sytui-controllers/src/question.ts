import {
  ControllerBase,
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";

/** A bounded option that can be selected for one question prompt. */
export interface QuestionOption {
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

/** One prompt in a question request. */
export interface QuestionPrompt {
  readonly question: string;
  readonly header?: string;
  readonly options: readonly QuestionOption[];
  readonly multiple?: boolean;
  /** Custom text answers are accepted by default. */
  readonly custom?: boolean;
}

/** A model-facing request, independent of sessions, transports, or storage. */
export interface QuestionRequest {
  readonly id: string;
  readonly title?: string;
  readonly questions: readonly QuestionPrompt[];
  /** Optional caller seed; the queue mints the effective instance identity. */
  readonly instanceToken?: string;
}

export interface QuestionRequestSnapshot extends QuestionRequest {
  readonly instanceToken: string;
  readonly questions: readonly QuestionPromptSnapshot[];
}

export interface QuestionPromptSnapshot extends QuestionPrompt {
  readonly header: string;
  readonly multiple: boolean;
  readonly custom: boolean;
  readonly options: readonly QuestionOption[];
}

/** Answers are ordered by prompt and may contain several labels for a multi-select prompt. */
export type QuestionAnswer = readonly string[];

export type QuestionResolution = "replied" | "cancelled" | "expired";

export interface QuestionHistoryEntry extends QuestionRequestSnapshot {
  readonly answers: readonly QuestionAnswer[];
  readonly resolution: QuestionResolution;
  readonly revision: bigint;
}

/** Bounded, unresolved answers selected while a request is being composed. */
export interface QuestionDraft {
  readonly id: string;
  readonly instanceToken: string;
  readonly answers: readonly QuestionAnswer[];
}

/** Backwards-friendly name for consumers that call resolved entries records. */
export type QuestionRecord = QuestionHistoryEntry;

export interface QuestionQueueOptions {
  readonly pending?: readonly QuestionRequest[];
  readonly history?: readonly QuestionHistoryEntry[];
  readonly maxPending?: number;
  readonly maxHistory?: number;
  /** Deterministic token source for tests or a persisted workflow boundary. */
  readonly instanceTokenFactory?: () => string;
}

export interface QuestionQueueSnapshot extends ControllerSnapshot {
  readonly kind: "question-queue";
  readonly pending: readonly QuestionRequestSnapshot[];
  readonly history: readonly QuestionHistoryEntry[];
  readonly maxPending: number;
  readonly maxHistory: number;
  readonly drafts: readonly QuestionDraft[];
}

export type QuestionActionKind = "select" | "reply" | "cancel" | "expire";

export interface QuestionAction {
  readonly id: string;
  readonly instanceToken: string;
  readonly kind: QuestionActionKind;
  readonly questionIndex?: number;
  readonly optionIndex?: number;
}

export type QuestionCommandId =
  | "question.select"
  | "question.reply"
  | "question.cancel"
  | "question.expire";

export type QuestionCommandInput = Readonly<{
  readonly kind: "command";
  readonly commandId: QuestionCommandId;
  readonly text?: string;
  readonly instanceToken?: string;
  readonly answers?: readonly QuestionAnswer[];
  readonly index?: number;
  readonly questionIndex?: number;
  readonly optionIndex?: number;
}>;

/** Adds answer payloads to the framework input only at this controller boundary. */
export type QuestionControllerInput = ControllerInput | QuestionCommandInput;

export const MAX_QUESTION_PENDING = 256;
export const MAX_QUESTION_HISTORY = 4_096;
export const MAX_QUESTION_COUNT = 4;
export const MIN_QUESTION_OPTIONS = 2;
export const MAX_QUESTION_OPTIONS = 4;
export const MAX_QUESTION_ANSWERS = 16;
export const MAX_QUESTION_ID_LENGTH = 256;
export const MAX_QUESTION_TOKEN_LENGTH = 256;
export const MAX_QUESTION_TEXT_LENGTH = 8_192;
export const MAX_QUESTION_HEADER_LENGTH = 64;

const QUESTION_COMMANDS: readonly QuestionCommandId[] = Object.freeze([
  "question.select",
  "question.reply",
  "question.cancel",
  "question.expire",
]);

/**
 * Bounded, transport-neutral question lifecycle state.
 *
 * Resolution always requires the request's current instance token. A reused
 * request ID can therefore never settle a newer request instance.
 */
export class QuestionQueueController extends ControllerBase<QuestionQueueSnapshot> {
  #nextInstance = 0n;
  #instanceTokenFactory: () => string = defaultInstanceToken;
  #tokenNamespace = "";

  constructor(options: QuestionQueueOptions = {}) {
    const maxPending = boundedMaximum(options.maxPending, MAX_QUESTION_PENDING);
    const maxHistory = boundedMaximum(options.maxHistory, MAX_QUESTION_HISTORY);
    const tokenFactory = options.instanceTokenFactory ?? defaultInstanceToken;
    const completeHistory = normalizeHistory(hydrationArray(options.history, "history"));
    const historyTokens = new Set<string>(completeHistory.map((entry) => entry.instanceToken));
    if (historyTokens.size !== completeHistory.length) {
      throw new ControllerInputError("question instance tokens must be unique");
    }
    const tokenNamespace = defaultTokenNamespace();
    let nextInstance = 0n;
    const pendingInputTokens = new Set<string>();
    const pending = normalizeRequests(hydrationArray(options.pending, "pending")).map((request) => {
      const inputToken = request.instanceToken;
      if (inputToken !== undefined) {
        if (historyTokens.has(inputToken) || pendingInputTokens.has(inputToken)) {
          throw new ControllerInputError("question instance tokens must be unique");
        }
        pendingInputTokens.add(inputToken);
      }
      const instanceToken = namespacedToken(
        inputToken ?? safeTokenFactory(tokenFactory),
        tokenNamespace,
        nextInstance,
      );
      nextInstance += 1n;
      if (historyTokens.has(instanceToken)) {
        throw new ControllerInputError("question instance tokens must be unique");
      }
      return withInstanceToken(request, instanceToken);
    });
    if (pending.length > maxPending) {
      throw new ControllerInputError(
        `question queue admits at most ${String(maxPending)} pending requests`,
      );
    }
    const pendingIds = new Set<string>();
    for (const request of pending) {
      if (pendingIds.has(request.id)) throw new ControllerInputError("question IDs must be unique");
      pendingIds.add(request.id);
    }
    super(
      Object.freeze({
        kind: "question-queue" as const,
        revision: 0n,
        status: "active" as const,
        pending: Object.freeze(pending),
        history: Object.freeze(completeHistory.slice(-maxHistory)),
        maxPending,
        maxHistory,
        drafts: Object.freeze([]),
      }),
    );
    this.#instanceTokenFactory = tokenFactory;
    this.#tokenNamespace = tokenNamespace;
    this.#nextInstance = nextInstance;
  }

  enqueue(request: QuestionRequest): ControllerResult<QuestionQueueSnapshot> {
    const active = this.active("question.enqueue");
    if (!active.ok) return active;
    const normalized = normalizeRequest(request);
    if (!normalized.ok) return normalized;
    if (this.snapshot.pending.some((candidate) => candidate.id === normalized.value.id)) {
      return failure(
        invalidInput("question.enqueue", normalized.value.id, "a request ID not already pending"),
      );
    }
    if (this.snapshot.pending.length >= this.snapshot.maxPending) {
      return failure(
        invalidInput(
          "question.enqueue",
          String(this.snapshot.pending.length),
          "a queue below its bound",
        ),
      );
    }
    const inputToken = normalized.value.instanceToken;
    if (inputToken !== undefined && this.hasToken(inputToken)) {
      return failure(
        invalidInput("question.enqueue", inputToken, "a request instance token not used before"),
      );
    }
    const instanceToken = this.nextInstanceToken(inputToken);
    return this.commitSnapshot(
      "question.enqueue",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        pending: Object.freeze([
          ...this.snapshot.pending,
          withInstanceToken(normalized.value, instanceToken),
        ]),
      }),
    );
  }

  reply(
    id: string,
    instanceToken: string | undefined,
    answers: readonly QuestionAnswer[],
  ): ControllerResult<QuestionQueueSnapshot> {
    return this.resolve(id, instanceToken, answers, "replied");
  }

  /** Toggle one option in the bounded draft for a pending request. */
  select(
    id: string,
    instanceToken: string | undefined,
    questionIndex: number | undefined,
    optionIndex: number | undefined,
  ): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.select");
    if (!request.ok) return request;
    if (
      !isBoundedIndex(questionIndex, request.value.questions.length) ||
      !isBoundedIndex(optionIndex, request.value.questions[questionIndex]?.options.length ?? 0)
    ) {
      return failure(
        invalidInput(
          "question.select",
          `${String(questionIndex ?? "missing")}:${String(optionIndex ?? "missing")}`,
          "a current question and option index",
        ),
      );
    }
    const prompt = request.value.questions[questionIndex];
    const option = prompt?.options[optionIndex];
    if (prompt === undefined || option === undefined) {
      return failure(invalidInput("question.select", "missing", "a current question option"));
    }
    const existing = this.snapshot.drafts.find(
      (draft) =>
        draft.id === request.value.id && draft.instanceToken === request.value.instanceToken,
    );
    const answers: QuestionAnswer[] =
      existing === undefined
        ? request.value.questions.map(() => [])
        : existing.answers.map((answer) => [...answer]);
    const current = answers[questionIndex] ?? [];
    const selected = current.includes(option.label);
    const next = prompt.multiple
      ? selected
        ? current.filter((label) => label !== option.label)
        : [...current, option.label]
      : [option.label];
    answers[questionIndex] = next;
    const draft: QuestionDraft = Object.freeze({
      id: request.value.id,
      instanceToken: request.value.instanceToken,
      answers: freezeAnswers(answers),
    });
    const revision = this.nextRevision();
    return this.commitSnapshot(
      "question.select",
      Object.freeze({
        ...this.snapshot,
        revision,
        drafts: Object.freeze([
          ...this.snapshot.drafts.filter(
            (candidate) =>
              candidate.id !== draft.id || candidate.instanceToken !== draft.instanceToken,
          ),
          draft,
        ]),
      }),
    );
  }

  /** Return the current draft for a pending request, if one exists. */
  draftAnswers(
    id: string,
    instanceToken: string | undefined,
  ): readonly QuestionAnswer[] | undefined {
    if (!isBoundedToken(instanceToken)) return undefined;
    return this.snapshot.drafts.find(
      (draft) => draft.id === id && draft.instanceToken === instanceToken,
    )?.answers;
  }

  cancel(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.cancel");
    if (!request.ok) return request;
    return this.commitResolution(
      request.value,
      emptyAnswers(request.value),
      "cancelled",
      "question.cancel",
    );
  }

  reject(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot> {
    return this.cancel(id, instanceToken);
  }

  expire(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.expire");
    if (!request.ok) return request;
    return this.commitResolution(
      request.value,
      emptyAnswers(request.value),
      "expired",
      "question.expire",
    );
  }

  dispatch(
    input: QuestionControllerInput,
  ): ControllerResult<ControllerDispatch<QuestionQueueSnapshot>> {
    const active = this.active("question.dispatch");
    if (!active.ok) return active;
    if (!isQuestionCommandInput(input)) {
      return failure(invalidInput("question.dispatch", input.kind, "a question command input"));
    }
    const id = input.text;
    if (id === undefined || id.length === 0 || id.length > MAX_QUESTION_ID_LENGTH) {
      return failure(invalidInput("question.dispatch", id ?? "missing", "a bounded request ID"));
    }
    if (input.instanceToken === undefined || !isBoundedToken(input.instanceToken)) {
      return failure(
        invalidInput(
          "question.dispatch",
          input.instanceToken ?? "missing",
          "the request instance token",
        ),
      );
    }
    const before = this.snapshot.revision;
    let result: ControllerResult<QuestionQueueSnapshot>;
    switch (input.commandId) {
      case "question.reply":
        if (input.answers === undefined) {
          return failure(
            invalidInput("question.dispatch", "missing", "bounded answers for question.reply"),
          );
        }
        result = this.reply(id, input.instanceToken, input.answers);
        break;
      case "question.cancel":
        result = this.cancel(id, input.instanceToken);
        break;
      case "question.expire":
        result = this.expire(id, input.instanceToken);
        break;
      case "question.select":
        result = this.select(id, input.instanceToken, input.questionIndex, input.optionIndex);
        break;
    }
    if (!result.ok) return result;
    return success(
      Object.freeze({
        commandId: input.commandId,
        changed: result.value.revision !== before,
        activated: true,
        snapshot: result.value,
      }),
    );
  }

  private resolve(
    id: string,
    instanceToken: string | undefined,
    answers: readonly QuestionAnswer[],
    resolution: QuestionResolution,
  ): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.reply");
    if (!request.ok) return request;
    const normalized = normalizeAnswers(request.value, answers);
    if (!normalized.ok) return normalized;
    return this.commitResolution(request.value, normalized.value, resolution, "question.reply");
  }

  private pendingRequest(
    id: string,
    instanceToken: string | undefined,
    operation: string,
  ): ControllerResult<QuestionRequestSnapshot> {
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_QUESTION_ID_LENGTH) {
      return failure(invalidInput(operation, id, "a bounded request ID"));
    }
    if (!isBoundedToken(instanceToken)) {
      return failure(
        invalidInput(operation, instanceToken ?? "missing", "the request instance token"),
      );
    }
    const request = this.snapshot.pending.find((candidate) => candidate.id === id);
    if (request === undefined) {
      return failure(invalidInput(operation, id, "an existing pending request ID"));
    }
    if (request.instanceToken !== instanceToken) {
      return failure(invalidInput(operation, instanceToken, "the current request instance token"));
    }
    return success(request);
  }

  private commitResolution(
    request: QuestionRequestSnapshot,
    answers: readonly QuestionAnswer[],
    resolution: QuestionResolution,
    operation: string,
  ): ControllerResult<QuestionQueueSnapshot> {
    const revision = this.nextRevision();
    const record: QuestionHistoryEntry = Object.freeze({
      ...request,
      answers: freezeAnswers(answers),
      resolution,
      revision,
    });
    return this.commitSnapshot(
      operation,
      Object.freeze({
        ...this.snapshot,
        revision,
        pending: Object.freeze(
          this.snapshot.pending.filter((candidate) => candidate.id !== request.id),
        ),
        history: Object.freeze([...this.snapshot.history, record].slice(-this.snapshot.maxHistory)),
        drafts: Object.freeze(
          this.snapshot.drafts.filter(
            (candidate) =>
              candidate.id !== request.id || candidate.instanceToken !== request.instanceToken,
          ),
        ),
      }),
    );
  }

  private commitSnapshot(
    operation: string,
    snapshot: QuestionQueueSnapshot,
  ): ControllerResult<QuestionQueueSnapshot> {
    const result = this.commit(snapshot);
    return result.ok ? result : failure({ ...result.error, operation });
  }

  private nextInstanceToken(seed?: string): string {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const sequence = this.#nextInstance;
      this.#nextInstance += 1n;
      const token = namespacedToken(
        seed ?? safeTokenFactory(this.#instanceTokenFactory),
        this.#tokenNamespace,
        sequence,
      );
      if (!this.hasToken(token)) {
        return token;
      }
    }
    throw new ControllerInputError("question instance token source did not provide a unique token");
  }

  private hasToken(token: string): boolean {
    return (
      this.snapshot.pending.some((request) => request.instanceToken === token) ||
      this.snapshot.history.some((entry) => entry.instanceToken === token)
    );
  }
}

export function questionActionId(
  request: QuestionRequestSnapshot,
  kind: Exclude<QuestionActionKind, "select">,
): string {
  return `question:${request.id}:${kind}:${request.instanceToken}`;
}

export function questionOptionActionId(
  request: QuestionRequestSnapshot,
  questionIndex: number,
  optionIndex: number,
): string {
  return `question:${request.id}:select:${request.instanceToken}:${String(questionIndex)}:${String(optionIndex)}`;
}

export function questionActionForId(
  snapshot: QuestionQueueSnapshot,
  actionId: string,
): QuestionAction | undefined {
  for (const request of snapshot.pending) {
    if (questionActionId(request, "reply") === actionId) {
      return Object.freeze({ id: request.id, instanceToken: request.instanceToken, kind: "reply" });
    }
    if (questionActionId(request, "cancel") === actionId) {
      return Object.freeze({
        id: request.id,
        instanceToken: request.instanceToken,
        kind: "cancel",
      });
    }
    if (questionActionId(request, "expire") === actionId) {
      return Object.freeze({
        id: request.id,
        instanceToken: request.instanceToken,
        kind: "expire",
      });
    }
    for (let questionIndex = 0; questionIndex < request.questions.length; questionIndex += 1) {
      const prompt = request.questions[questionIndex];
      if (prompt === undefined) continue;
      for (let optionIndex = 0; optionIndex < prompt.options.length; optionIndex += 1) {
        if (questionOptionActionId(request, questionIndex, optionIndex) === actionId) {
          return Object.freeze({
            id: request.id,
            instanceToken: request.instanceToken,
            kind: "select",
            questionIndex,
            optionIndex,
          });
        }
      }
    }
  }
  return undefined;
}

function normalizeRequests(requests: readonly QuestionRequest[]): QuestionRequest[] {
  return requests.map((request) => {
    const normalized = normalizeRequest(request);
    if (!normalized.ok) throw new ControllerInputError("unbounded or malformed request");
    return normalized.value;
  });
}

function normalizeHistory(history: readonly QuestionHistoryEntry[]): QuestionHistoryEntry[] {
  return history.map((entry) => {
    const request = normalizeRequest(entry);
    if (!request.ok || typeof entry.revision !== "bigint" || !isResolution(entry.resolution)) {
      throw new ControllerInputError("question history contains an invalid record");
    }
    const snapshot = withInstanceToken(request.value, entry.instanceToken);
    const answers = normalizeAnswers(snapshot, entry.answers);
    if (!answers.ok) throw new ControllerInputError("question history contains invalid answers");
    return Object.freeze({
      ...snapshot,
      answers: freezeAnswers(answers.value),
      resolution: entry.resolution,
      revision: entry.revision,
    });
  });
}

function normalizeRequest(request: QuestionRequest): ControllerResult<QuestionRequest> {
  try {
    if (!isRecord(request)) return malformedRequest();
    const id = request.id;
    const title = request.title;
    const instanceToken = request.instanceToken;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.length > MAX_QUESTION_ID_LENGTH ||
      (title !== undefined &&
        (typeof title !== "string" || title.length > MAX_QUESTION_TEXT_LENGTH)) ||
      (instanceToken !== undefined && !isBoundedToken(instanceToken)) ||
      !Array.isArray(request.questions) ||
      request.questions.length < 1 ||
      request.questions.length > MAX_QUESTION_COUNT
    ) {
      return malformedRequest();
    }
    const questions = request.questions.map(normalizePrompt);
    return success(
      Object.freeze({
        id,
        ...(title === undefined ? {} : { title }),
        questions: Object.freeze(questions),
        ...(instanceToken === undefined ? {} : { instanceToken }),
      }),
    );
  } catch (cause: unknown) {
    return failure(
      invalidInput("question.request", describeCause(cause), "bounded question request fields"),
    );
  }
}

function normalizePrompt(prompt: QuestionPrompt): QuestionPromptSnapshot {
  if (!isRecord(prompt)) throw new Error("question prompt must be an object");
  const question = prompt.question;
  const header = prompt.header;
  const multiple = prompt.multiple;
  const custom = prompt.custom;
  if (
    typeof question !== "string" ||
    question.trim().length === 0 ||
    question.length > MAX_QUESTION_TEXT_LENGTH ||
    (header !== undefined &&
      (typeof header !== "string" ||
        header.trim().length === 0 ||
        header.length > MAX_QUESTION_HEADER_LENGTH)) ||
    (multiple !== undefined && typeof multiple !== "boolean") ||
    (custom !== undefined && typeof custom !== "boolean") ||
    !Array.isArray(prompt.options) ||
    prompt.options.length < MIN_QUESTION_OPTIONS ||
    prompt.options.length > MAX_QUESTION_OPTIONS
  ) {
    throw new Error("question prompts must contain bounded fields and options");
  }
  const options = prompt.options.map(normalizeOption);
  const labels = new Set<string>();
  let recommended = 0;
  for (const option of options) {
    if (labels.has(option.label)) throw new Error("question option labels must be unique");
    labels.add(option.label);
    if (option.recommended === true) recommended += 1;
  }
  if (recommended > 1) throw new Error("question prompts allow one recommended option");
  return Object.freeze({
    question,
    header: header ?? question.slice(0, MAX_QUESTION_HEADER_LENGTH),
    options: Object.freeze(options),
    multiple: multiple === true,
    custom: custom !== false,
  });
}

function normalizeOption(option: QuestionOption): QuestionOption {
  if (!isRecord(option)) throw new Error("question options must be objects");
  const label = option.label;
  const description = option.description;
  const recommended = option.recommended;
  if (
    typeof label !== "string" ||
    label.trim().length === 0 ||
    label.length > MAX_QUESTION_TEXT_LENGTH ||
    (description !== undefined &&
      (typeof description !== "string" || description.length > MAX_QUESTION_TEXT_LENGTH)) ||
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

function normalizeAnswers(
  request: QuestionRequestSnapshot,
  answers: readonly QuestionAnswer[],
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
      if (answer.length > MAX_QUESTION_ANSWERS || (!prompt.multiple && answer.length > 1)) {
        return failure(invalidInput("question.reply", "answer count", "bounded prompt answers"));
      }
      const seen = new Set<string>();
      const values: string[] = [];
      for (const value of answer) {
        if (
          typeof value !== "string" ||
          value.trim().length === 0 ||
          value.length > MAX_QUESTION_TEXT_LENGTH ||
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

function withInstanceToken(
  request: QuestionRequest,
  instanceToken: string,
): QuestionRequestSnapshot {
  if (!isBoundedToken(instanceToken)) {
    throw new ControllerInputError("question instance tokens must be bounded");
  }
  return Object.freeze({
    ...request,
    questions: Object.freeze(request.questions.map(normalizePrompt)),
    instanceToken,
  });
}

function namespacedToken(generated: unknown, namespace: string, sequence: bigint): string {
  const marker = `question-${namespace}-${sequence.toString(36)}`;
  if (marker.length >= MAX_QUESTION_TOKEN_LENGTH) {
    throw new ControllerInputError("question instance token sequence exceeded its bound");
  }
  const source = isBoundedToken(generated) ? generated : "generated";
  const sourceLength = Math.max(1, MAX_QUESTION_TOKEN_LENGTH - marker.length - 1);
  return `${source.slice(0, sourceLength)}-${marker}`;
}

let tokenNamespaceSequence = 0n;

function defaultTokenNamespace(): string {
  const sequence = (tokenNamespaceSequence++).toString(36);
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${sequence}-${globalThis.crypto.randomUUID()}`;
  }
  return `${sequence}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function safeTokenFactory(factory: () => string): unknown {
  try {
    return factory();
  } catch {
    return undefined;
  }
}

function hydrationArray<Value>(
  value: readonly Value[] | undefined,
  field: "pending" | "history",
): readonly Value[] {
  if (value === undefined) return [];
  if (Object.prototype.toString.call(value) !== "[object Array]") {
    throw new ControllerInputError(`question ${field} must be an array`);
  }
  return Array.from(value);
}

function boundedMaximum(value: number | undefined, maximum: number): number {
  if (value === undefined) return maximum;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ControllerInputError("question queue bounds must be positive integers");
  }
  return Math.min(value, maximum);
}

function malformedRequest(): ControllerResult<QuestionRequest> {
  return failure(
    invalidInput("question.request", "unbounded or malformed request", "bounded question fields"),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isBoundedToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_QUESTION_TOKEN_LENGTH &&
    !/\p{C}/u.test(value)
  );
}

function isBoundedIndex(value: number | undefined, length: number): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value < length;
}

function isResolution(value: string): value is QuestionResolution {
  return value === "replied" || value === "cancelled" || value === "expired";
}

function isQuestionCommand(value: string): value is QuestionCommandId {
  return QUESTION_COMMANDS.some((command) => command === value);
}

function isQuestionCommandInput(input: QuestionControllerInput): input is QuestionCommandInput {
  return input.kind === "command" && isQuestionCommand(input.commandId);
}

function freezeAnswers(answers: readonly QuestionAnswer[]): readonly QuestionAnswer[] {
  return Object.freeze(answers.map((answer) => Object.freeze([...answer])));
}

function emptyAnswers(request: QuestionRequestSnapshot): readonly QuestionAnswer[] {
  return Object.freeze(request.questions.map(() => Object.freeze([])));
}

function defaultInstanceToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `question-${globalThis.crypto.randomUUID()}`;
  }
  return `question-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
