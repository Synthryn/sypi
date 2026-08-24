import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import {
  canonicalActionId,
  isBoundedToken as isBoundedQuestionToken,
  isPlainRecord as isRecord,
  mintInstanceToken,
  normalizeQuestionAnswers,
  normalizeQuestionPrompt,
  normalizeQuestionRequest,
} from "./queue-validation.ts";
import { TextInputController } from "./text-input.ts";
import {
  customInputKey,
  defaultQuestionInstanceToken,
  draftAnswersForRequest,
  emptyQuestionAnswers,
  freezeQuestionAnswers,
  isBoundedQuestionText,
  questionCustomActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
} from "./question-input.ts";

export { questionCustomActionId, questionCustomInputActionId, questionCustomInputCancelActionId };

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

const QUESTION_VALIDATION = Object.freeze({
  id: MAX_QUESTION_ID_LENGTH,
  token: MAX_QUESTION_TOKEN_LENGTH,
  text: MAX_QUESTION_TEXT_LENGTH,
  header: MAX_QUESTION_HEADER_LENGTH,
  count: MAX_QUESTION_COUNT,
  minimumOptions: MIN_QUESTION_OPTIONS,
  maximumOptions: MAX_QUESTION_OPTIONS,
  maximumAnswers: MAX_QUESTION_ANSWERS,
});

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
  #instanceTokenFactory: () => string = defaultQuestionInstanceToken;
  #tokenNamespace = "";
  readonly #customInputs = new Map<
    string,
    {
      readonly controller: TextInputController;
      readonly unsubscribe: () => void;
    }
  >();

  constructor(options: QuestionQueueOptions = {}) {
    const maxPending = boundedMaximum(options.maxPending, MAX_QUESTION_PENDING);
    const maxHistory = boundedMaximum(options.maxHistory, MAX_QUESTION_HISTORY);
    const tokenFactory = options.instanceTokenFactory ?? defaultQuestionInstanceToken;
    const completeHistory = normalizeHistory(hydrationArray(options.history, "history"));
    const historyTokens = new Set<string>(completeHistory.map((entry) => entry.instanceToken));
    if (historyTokens.size !== completeHistory.length) {
      throw new ControllerInputError("question instance tokens must be unique");
    }
    const tokenNamespace = defaultTokenNamespace();
    let nextInstance = 0n;
    const pendingInputTokens = new Set<string>();
    const usedTokens = new Set<string>(historyTokens);
    const pending = normalizeRequests(hydrationArray(options.pending, "pending")).map((request) => {
      const inputToken = request.instanceToken;
      if (inputToken !== undefined) {
        if (historyTokens.has(inputToken) || pendingInputTokens.has(inputToken)) {
          throw new ControllerInputError("question instance tokens must be unique");
        }
        pendingInputTokens.add(inputToken);
      }
      const instanceToken = mintInstanceToken({
        prefix: "question",
        seed: inputToken,
        generated: inputToken ?? safeTokenFactory(tokenFactory),
        namespace: tokenNamespace,
        used: usedTokens,
        nextSequence: () => {
          const sequence = nextInstance;
          nextInstance += 1n;
          return sequence;
        },
        maximumLength: MAX_QUESTION_TOKEN_LENGTH,
        sequenceError: "question instance token sequence exceeded its bound",
        uniquenessError: "question instance token source did not provide a unique token",
      });
      usedTokens.add(instanceToken);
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
      answers: freezeQuestionAnswers(answers),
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

  /** Return the retained text controller for one custom prompt. */
  customInput(
    id: string,
    instanceToken: string | undefined,
    questionIndex: number,
  ): TextInputController | undefined {
    const request = this.pendingRequest(id, instanceToken, "question.custom-input");
    if (!request.ok || !isBoundedIndex(questionIndex, request.value.questions.length)) {
      return undefined;
    }
    const prompt = request.value.questions[questionIndex];
    if (prompt === undefined || !prompt.custom) return undefined;
    const key = customInputKey(request.value.id, request.value.instanceToken, questionIndex);
    const retained = this.#customInputs.get(key);
    if (retained !== undefined) return retained.controller;
    const draft = this.draftAnswers(request.value.id, request.value.instanceToken);
    const initial = draft?.[questionIndex]?.[0] ?? "";
    const input = new TextInputController({
      value: isBoundedQuestionText(initial, MAX_QUESTION_TEXT_LENGTH) ? initial : "",
      maxLength: MAX_QUESTION_TEXT_LENGTH,
    });
    const unsubscribe = input.subscribe((snapshot) => {
      this.updateCustomDraft(
        request.value.id,
        request.value.instanceToken,
        questionIndex,
        snapshot.value,
      );
    });
    this.#customInputs.set(key, Object.freeze({ controller: input, unsubscribe }));
    return input;
  }

  override dispose(): ControllerResult<null> {
    const result = super.dispose();
    for (const [key, retained] of this.#customInputs) {
      retained.unsubscribe();
      retained.controller.dispose();
      this.#customInputs.delete(key);
    }
    return result;
  }

  cancel(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.cancel");
    if (!request.ok) return request;
    return this.commitResolution(
      request.value,
      emptyQuestionAnswers(request.value),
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
      emptyQuestionAnswers(request.value),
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
      return failure(
        invalidInput(
          "question.dispatch",
          isRecord(input) && typeof input.kind === "string" ? input.kind : "malformed",
          "a question command input",
        ),
      );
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
      answers: freezeQuestionAnswers(answers),
      resolution,
      revision,
    });
    const result = this.commitSnapshot(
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
    if (result.ok) this.releaseCustomInputs(request.id, request.instanceToken);
    return result;
  }

  private updateCustomDraft(
    id: string,
    instanceToken: string,
    questionIndex: number,
    text: string,
  ): void {
    const active = this.active("question.custom-input");
    if (!active.ok || !isBoundedQuestionText(text, MAX_QUESTION_TEXT_LENGTH)) {
      if (text.trim().length === 0) this.clearCustomDraft(id, instanceToken, questionIndex);
      return;
    }
    const request = this.snapshot.pending.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    if (request === undefined || !request.questions[questionIndex]?.custom) return;
    const existing = this.snapshot.drafts.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    const answers = draftAnswersForRequest(request, existing?.answers);
    const current = answers[questionIndex] ?? [];
    if (current.length === 1 && current[0] === text) return;
    answers[questionIndex] = [text];
    this.commitSnapshot(
      "question.custom-input",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        drafts: Object.freeze([
          ...this.snapshot.drafts.filter(
            (candidate) => candidate.id !== id || candidate.instanceToken !== instanceToken,
          ),
          Object.freeze({ id, instanceToken, answers: freezeQuestionAnswers(answers) }),
        ]),
      }),
    );
  }

  private clearCustomDraft(id: string, instanceToken: string, questionIndex: number): void {
    const request = this.snapshot.pending.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    if (request === undefined || questionIndex < 0 || questionIndex >= request.questions.length)
      return;
    const existing = this.snapshot.drafts.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    if (existing === undefined || existing.answers[questionIndex]?.length !== 1) return;
    const answers = draftAnswersForRequest(request, existing.answers);
    if ((answers[questionIndex] ?? []).length === 0) return;
    answers[questionIndex] = [];
    const hasAnswer = answers.some((answer) => answer.length > 0);
    const drafts = this.snapshot.drafts.filter(
      (candidate) => candidate.id !== id || candidate.instanceToken !== instanceToken,
    );
    if (hasAnswer) {
      drafts.push(Object.freeze({ id, instanceToken, answers: freezeQuestionAnswers(answers) }));
    }
    this.commitSnapshot(
      "question.custom-input",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        drafts: Object.freeze(drafts),
      }),
    );
  }

  private releaseCustomInputs(id: string, instanceToken: string): void {
    const prefix = `${id}\u0000${instanceToken}\u0000`;
    for (const [key, retained] of this.#customInputs) {
      if (!key.startsWith(prefix)) continue;
      retained.unsubscribe();
      retained.controller.dispose();
      this.#customInputs.delete(key);
    }
  }

  private commitSnapshot(
    operation: string,
    snapshot: QuestionQueueSnapshot,
  ): ControllerResult<QuestionQueueSnapshot> {
    const result = this.commit(snapshot);
    return result.ok ? result : failure({ ...result.error, operation });
  }

  private nextInstanceToken(seed?: string): string {
    return mintInstanceToken({
      prefix: "question",
      seed,
      generated: seed ?? safeTokenFactory(this.#instanceTokenFactory),
      namespace: this.#tokenNamespace,
      used: new Set<string>([
        ...this.snapshot.pending.map((request) => request.instanceToken),
        ...this.snapshot.history.map((entry) => entry.instanceToken),
      ]),
      nextSequence: () => {
        const sequence = this.#nextInstance;
        this.#nextInstance += 1n;
        return sequence;
      },
      maximumLength: MAX_QUESTION_TOKEN_LENGTH,
      sequenceError: "question instance token sequence exceeded its bound",
      uniquenessError: "question instance token source did not provide a unique token",
    });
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
    const replyId = questionActionId(request, "reply");
    const cancelId = questionActionId(request, "cancel");
    const expireId = questionActionId(request, "expire");
    const canonicalReceived = canonicalActionId(actionId);
    if (
      canonicalReceived === canonicalActionId(replyId) ||
      actionId === `question:${request.id}:reply:${request.instanceToken}`
    ) {
      return Object.freeze({ id: request.id, instanceToken: request.instanceToken, kind: "reply" });
    }
    if (
      canonicalReceived === canonicalActionId(cancelId) ||
      actionId === `question:${request.id}:cancel:${request.instanceToken}`
    ) {
      return Object.freeze({
        id: request.id,
        instanceToken: request.instanceToken,
        kind: "cancel",
      });
    }
    if (
      canonicalReceived === canonicalActionId(expireId) ||
      actionId === `question:${request.id}:expire:${request.instanceToken}`
    ) {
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
        const optionId = questionOptionActionId(request, questionIndex, optionIndex);
        const rawOptionId = `question:${request.id}:select:${request.instanceToken}:${String(questionIndex)}:${String(optionIndex)}`;
        if (canonicalReceived === canonicalActionId(optionId) || actionId === rawOptionId) {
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
    try {
      if (!isRecord(entry)) throw new ControllerInputError("invalid record");
      const request = normalizeRequest(entry);
      if (!request.ok || typeof entry.revision !== "bigint" || !isResolution(entry.resolution)) {
        throw new ControllerInputError("invalid record");
      }
      const snapshot = withInstanceToken(request.value, entry.instanceToken);
      const answers = normalizeAnswers(snapshot, entry.answers);
      if (!answers.ok) throw new ControllerInputError("invalid answers");
      return Object.freeze({
        ...snapshot,
        answers: freezeQuestionAnswers(answers.value),
        resolution: entry.resolution,
        revision: entry.revision,
      });
    } catch {
      throw new ControllerInputError("question history contains an invalid record");
    }
  });
}

function normalizeRequest(request: QuestionRequest): ControllerResult<QuestionRequest> {
  return normalizeQuestionRequest(request, QUESTION_VALIDATION);
}

function normalizeAnswers(
  request: QuestionRequestSnapshot,
  answers: readonly QuestionAnswer[],
): ControllerResult<readonly QuestionAnswer[]> {
  return normalizeQuestionAnswers(request, answers, QUESTION_VALIDATION);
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
    questions: Object.freeze(
      request.questions.map((prompt) => normalizeQuestionPrompt(prompt, QUESTION_VALIDATION)),
    ),
    instanceToken,
  });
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

function isBoundedToken(value: unknown): value is string {
  return isBoundedQuestionToken(value, MAX_QUESTION_TOKEN_LENGTH);
}

function isBoundedIndex(value: number | undefined, length: number): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value < length;
}

function isResolution(value: string): value is QuestionResolution {
  return value === "replied" || value === "cancelled" || value === "expired";
}

function isQuestionCommandInput(input: QuestionControllerInput): input is QuestionCommandInput {
  return (
    isRecord(input) &&
    input.kind === "command" &&
    typeof input.commandId === "string" &&
    QUESTION_COMMANDS.some((command) => command === input.commandId)
  );
}
