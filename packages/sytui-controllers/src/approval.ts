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
  isBoundedToken as isBoundedApprovalToken,
  isPlainRecord as isRecord,
  mintInstanceToken,
  namespacedToken,
  normalizeApprovalRequest,
} from "./queue-validation.ts";

export type ApprovalRisk = "low" | "medium" | "high" | "critical";
export type ApprovalDecision = "approved" | "rejected" | "deferred";

export interface ApprovalRequest {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly risk?: ApprovalRisk;
  readonly tool?: string;
  readonly details?: string;
  /** Optional caller seed; the queue mints the effective instance identity. */
  readonly instanceToken?: string;
}

export interface ApprovalRequestSnapshot extends ApprovalRequest {
  readonly instanceToken: string;
}

export interface ApprovalRecord extends ApprovalRequestSnapshot {
  readonly decision: ApprovalDecision;
  readonly revision: bigint;
}

export interface ApprovalQueueOptions {
  readonly pending?: readonly ApprovalRequest[];
  readonly history?: readonly ApprovalRecord[];
  readonly maxPending?: number;
  readonly maxHistory?: number;
  /** Deterministic token source for tests or a persisted workflow boundary. */
  readonly instanceTokenFactory?: () => string;
}

export interface ApprovalQueueSnapshot extends ControllerSnapshot {
  readonly kind: "approval-queue";
  readonly pending: readonly ApprovalRequestSnapshot[];
  readonly history: readonly ApprovalRecord[];
  readonly maxPending: number;
  readonly maxHistory: number;
}

export interface ApprovalAction {
  readonly id: string;
  readonly instanceToken: string;
  readonly decision: ApprovalDecision;
}

export function approvalActionId(
  request: ApprovalRequestSnapshot,
  decision: ApprovalDecision,
): string {
  return `approval:${request.id}:${decision}:${request.instanceToken}`;
}

export function approvalActionForId(
  snapshot: ApprovalQueueSnapshot,
  actionId: string,
): ApprovalAction | undefined {
  for (const request of snapshot.pending) {
    for (const decision of ["approved", "rejected", "deferred"] as const) {
      const rawActionId = `approval:${request.id}:${decision}:${request.instanceToken}`;
      if (
        actionId === rawActionId ||
        canonicalActionId(actionId) === canonicalActionId(approvalActionId(request, decision))
      ) {
        return Object.freeze({ id: request.id, instanceToken: request.instanceToken, decision });
      }
    }
  }
  return undefined;
}

export const MAX_APPROVAL_PENDING = 256;
export const MAX_APPROVAL_HISTORY = 4_096;
export const MAX_APPROVAL_TEXT_LENGTH = 8_192;
export const MAX_APPROVAL_ID_LENGTH = 256;

const APPROVAL_VALIDATION = Object.freeze({
  id: MAX_APPROVAL_ID_LENGTH,
  text: MAX_APPROVAL_TEXT_LENGTH,
});

type ApprovalCommand = "approval.approve" | "approval.reject" | "approval.defer";

/**
 * A bounded permission queue for tool calls and other agent actions.
 * Decisions are explicit mutations, so a stream cannot race a modal's state.
 */
export class ApprovalQueueController extends ControllerBase<ApprovalQueueSnapshot> {
  #nextInstance = 0n;
  #instanceTokenFactory: () => string = defaultInstanceToken;
  #tokenNamespace = "";

  constructor(options: ApprovalQueueOptions = {}) {
    const maxPending = boundedMaximum(
      options.maxPending ?? MAX_APPROVAL_PENDING,
      MAX_APPROVAL_PENDING,
    );
    const maxHistory = boundedMaximum(
      options.maxHistory ?? MAX_APPROVAL_HISTORY,
      MAX_APPROVAL_HISTORY,
    );
    const tokenFactory = options.instanceTokenFactory ?? defaultInstanceToken;
    const normalizedPending = normalizeRequests(hydrationArray(options.pending, "pending"));
    if (normalizedPending.length > maxPending) {
      throw new ControllerInputError(
        `approval queue admits at most ${String(maxPending)} pending requests`,
      );
    }
    const completeHistory = normalizeHistory(hydrationArray(options.history, "history"));
    const historyTokens = new Set<string>(completeHistory.map((record) => record.instanceToken));
    if (historyTokens.size !== completeHistory.length) {
      throw new ControllerInputError("approval instance tokens must be unique");
    }
    const tokenNamespace = defaultTokenNamespace();
    let nextInstance = 0n;
    const pendingInputTokens = new Set<string>();
    const usedTokens = new Set<string>(historyTokens);
    const pending = normalizedPending.map((request) => {
      const inputToken = request.instanceToken;
      if (inputToken !== undefined) {
        if (historyTokens.has(inputToken) || pendingInputTokens.has(inputToken)) {
          throw new ControllerInputError("approval instance tokens must be unique");
        }
        pendingInputTokens.add(inputToken);
      }
      const instanceToken = mintInstanceToken({
        prefix: "approval",
        seed: inputToken,
        generated: inputToken ?? safeTokenFactory(tokenFactory),
        namespace: tokenNamespace,
        used: usedTokens,
        nextSequence: () => {
          const sequence = nextInstance;
          nextInstance += 1n;
          return sequence;
        },
        maximumLength: MAX_APPROVAL_ID_LENGTH,
        sequenceError: "approval instance token sequence exceeded its bound",
        uniquenessError: "approval instance token source did not provide a unique token",
      });
      usedTokens.add(instanceToken);
      return withInstanceToken(request, instanceToken);
    });
    const pendingIds = new Set<string>();
    const pendingTokens = new Set<string>();
    for (const request of pending) {
      if (pendingIds.has(request.id)) throw new ControllerInputError("approval IDs must be unique");
      if (pendingTokens.has(request.instanceToken))
        throw new ControllerInputError("approval instance tokens must be unique");
      pendingIds.add(request.id);
      pendingTokens.add(request.instanceToken);
    }
    super(
      Object.freeze({
        kind: "approval-queue" as const,
        revision: 0n,
        status: "active" as const,
        pending: Object.freeze(pending),
        history: Object.freeze(completeHistory.slice(-maxHistory)),
        maxPending,
        maxHistory,
      }),
    );
    this.#instanceTokenFactory = tokenFactory;
    this.#tokenNamespace = tokenNamespace;
    this.#nextInstance = nextInstance;
  }

  enqueue(request: ApprovalRequest): ControllerResult<ApprovalQueueSnapshot> {
    const normalized = normalizeRequest(request);
    if (!normalized.ok) return normalized;
    if (this.snapshot.pending.some((candidate) => candidate.id === normalized.value.id)) {
      return failure(
        invalidInput("approval.enqueue", normalized.value.id, "a request ID not already pending"),
      );
    }
    if (this.snapshot.pending.length >= this.snapshot.maxPending) {
      return failure(
        invalidInput(
          "approval.enqueue",
          String(this.snapshot.pending.length),
          "a queue below its bound",
        ),
      );
    }
    const inputToken = normalized.value.instanceToken;
    if (inputToken !== undefined && this.hasToken(inputToken)) {
      return failure(
        invalidInput("approval.enqueue", inputToken, "a request instance token not used before"),
      );
    }
    const nextRequest = withInstanceToken(normalized.value, this.nextInstanceToken(inputToken));
    return this.commitSnapshot(
      "approval.enqueue",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        pending: Object.freeze([...this.snapshot.pending, nextRequest]),
      }),
    );
  }

  decide(
    id: string,
    instanceToken: string | undefined,
    decision: ApprovalDecision,
  ): ControllerResult<ApprovalQueueSnapshot> {
    if (!isDecision(decision)) {
      return failure(
        invalidInput("approval.decide", String(decision), "a valid approval decision"),
      );
    }
    if (instanceToken === undefined || !isBoundedToken(instanceToken)) {
      return failure(
        invalidInput("approval.decide", instanceToken ?? "missing", "the request instance token"),
      );
    }
    const index = this.snapshot.pending.findIndex((request) => request.id === id);
    if (index < 0)
      return failure(invalidInput("approval.decide", id, "an existing pending request ID"));
    const revision = this.nextRevision();
    const request = this.snapshot.pending[index];
    if (request === undefined)
      return failure(invalidInput("approval.decide", id, "an existing request"));
    if (request.instanceToken !== instanceToken) {
      return failure(
        invalidInput("approval.decide", instanceToken, "the current request instance token"),
      );
    }
    const record = Object.freeze({ ...request, decision, revision });
    const pending = this.snapshot.pending.filter((candidate) => candidate.id !== id);
    const history = [...this.snapshot.history, record].slice(-this.snapshot.maxHistory);
    return this.commitSnapshot(
      "approval.decide",
      Object.freeze({
        ...this.snapshot,
        revision,
        pending: Object.freeze(pending),
        history: Object.freeze(history),
      }),
    );
  }

  approve(id: string, instanceToken?: string): ControllerResult<ApprovalQueueSnapshot> {
    return this.decide(id, instanceToken, "approved");
  }

  reject(id: string, instanceToken?: string): ControllerResult<ApprovalQueueSnapshot> {
    return this.decide(id, instanceToken, "rejected");
  }

  defer(id: string, instanceToken?: string): ControllerResult<ApprovalQueueSnapshot> {
    return this.decide(id, instanceToken, "deferred");
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<ApprovalQueueSnapshot>> {
    const active = this.active("approval.dispatch");
    if (!active.ok) return active;
    if (!isRecord(input) || input.kind !== "command") {
      return failure(
        invalidInput(
          "approval.dispatch",
          isRecord(input) && typeof input.kind === "string" ? input.kind : "malformed",
          "a command input",
        ),
      );
    }
    const command = input.commandId;
    if (typeof command !== "string" || !isApprovalCommand(command)) {
      return failure(
        invalidInput(
          "approval.dispatch",
          typeof command === "string" ? command : "malformed",
          "an approval decision command",
        ),
      );
    }
    const id = input.text;
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_APPROVAL_ID_LENGTH) {
      return failure(
        invalidInput(
          "approval.dispatch",
          typeof id === "string" ? id : "missing",
          "a bounded request ID",
        ),
      );
    }
    if (!isBoundedToken(input.instanceToken)) {
      return failure(
        invalidInput(
          "approval.dispatch",
          input.instanceToken ?? "missing",
          "the request instance token",
        ),
      );
    }
    const decision =
      command === "approval.approve"
        ? "approved"
        : command === "approval.reject"
          ? "rejected"
          : "deferred";
    const result = this.decide(id, input.instanceToken, decision);
    if (!result.ok) return result;
    return success({
      commandId: command,
      changed: true,
      activated: true,
      snapshot: result.value,
    });
  }

  private commitSnapshot(
    operation: string,
    snapshot: ApprovalQueueSnapshot,
  ): ControllerResult<ApprovalQueueSnapshot> {
    const result = this.commit(snapshot);
    return result.ok ? result : failure({ ...result.error, operation });
  }

  private nextInstanceToken(seed?: string): string {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const sequence = this.#nextInstance;
      this.#nextInstance += 1n;
      const token = namespacedToken(
        "approval",
        seed ?? safeTokenFactory(this.#instanceTokenFactory),
        this.#tokenNamespace,
        sequence,
        MAX_APPROVAL_ID_LENGTH,
        "approval instance token sequence exceeded its bound",
      );
      if (token !== seed && !this.hasToken(token)) {
        return token;
      }
    }
    throw new ControllerInputError("approval instance token source did not provide a unique token");
  }

  private hasToken(token: string): boolean {
    return (
      this.snapshot.pending.some((request) => request.instanceToken === token) ||
      this.snapshot.history.some((record) => record.instanceToken === token)
    );
  }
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
    throw new ControllerInputError(`approval ${field} must be an array`);
  }
  return Array.from(value);
}

function normalizeRequests(requests: readonly ApprovalRequest[]): ApprovalRequest[] {
  return requests.map((request) => {
    const normalized = normalizeRequest(request);
    if (!normalized.ok) throw new ControllerInputError(normalized.error.received.join(" "));
    return normalized.value;
  });
}

function withInstanceToken(
  request: ApprovalRequest,
  instanceToken: string,
): ApprovalRequestSnapshot {
  if (!isBoundedToken(instanceToken)) {
    throw new ControllerInputError("approval instance tokens must be bounded");
  }
  return Object.freeze({ ...request, instanceToken });
}

function normalizeHistory(history: readonly ApprovalRecord[]): ApprovalRecord[] {
  return history.map((record) => {
    try {
      if (!isRecord(record)) throw new ControllerInputError("invalid record");
      const request = normalizeRequest(record);
      if (!request.ok || !isDecision(record.decision) || typeof record.revision !== "bigint") {
        throw new ControllerInputError("invalid record");
      }
      if (!isBoundedToken(record.instanceToken)) {
        throw new ControllerInputError("invalid instance token");
      }
      return Object.freeze({
        ...request.value,
        instanceToken: record.instanceToken,
        decision: record.decision,
        revision: record.revision,
      });
    } catch {
      throw new ControllerInputError("approval history contains an invalid record");
    }
  });
}

function normalizeRequest(request: ApprovalRequest): ControllerResult<ApprovalRequest> {
  return normalizeApprovalRequest(request, APPROVAL_VALIDATION);
}

function boundedMaximum(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new ControllerInputError("approval bounds must be positive integers");
  return Math.min(value, maximum);
}

function isDecision(value: string): value is ApprovalDecision {
  return value === "approved" || value === "rejected" || value === "deferred";
}

function isBoundedToken(value: unknown): value is string {
  return isBoundedApprovalToken(value, MAX_APPROVAL_ID_LENGTH);
}

function defaultInstanceToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `approval-${globalThis.crypto.randomUUID()}`;
  }
  return `approval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function isApprovalCommand(value: string): value is ApprovalCommand {
  return value === "approval.approve" || value === "approval.reject" || value === "approval.defer";
}
