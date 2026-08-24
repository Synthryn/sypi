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

export type ApprovalRisk = "low" | "medium" | "high" | "critical";
export type ApprovalDecision = "approved" | "rejected" | "deferred";

export interface ApprovalRequest {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly risk?: ApprovalRisk;
  readonly tool?: string;
  readonly details?: string;
  /** Caller-owned identity for persisted/replayed requests. */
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
      if (approvalActionId(request, decision) === actionId) {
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

type ApprovalCommand = "approval.approve" | "approval.reject" | "approval.defer";

/**
 * A bounded permission queue for tool calls and other agent actions.
 * Decisions are explicit mutations, so a stream cannot race a modal's state.
 */
export class ApprovalQueueController extends ControllerBase<ApprovalQueueSnapshot> {
  #nextInstance = 0n;
  #instanceTokenFactory: () => string = defaultInstanceToken;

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
    const normalizedPending = normalizeRequests(options.pending ?? []);
    if (normalizedPending.length > maxPending) {
      throw new ControllerInputError(
        `approval queue admits at most ${String(maxPending)} pending requests`,
      );
    }
    const history = normalizeHistory(options.history ?? []).slice(-maxHistory);
    const allTokens = new Set<string>(history.map((record) => record.instanceToken));
    if (allTokens.size !== history.length) {
      throw new ControllerInputError("approval instance tokens must be unique");
    }
    const pending = normalizedPending.map((request) => {
      const instanceToken =
        request.instanceToken ?? createInitialToken(tokenFactory, allTokens, "approval");
      if (allTokens.has(instanceToken)) {
        throw new ControllerInputError("approval instance tokens must be unique");
      }
      allTokens.add(instanceToken);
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
        history: Object.freeze(history),
        maxPending,
        maxHistory,
      }),
    );
    this.#instanceTokenFactory = tokenFactory;
    this.#nextInstance = BigInt(pending.length);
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
    const nextRequest = withInstanceToken(normalized.value, this.nextInstanceToken());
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
    if (input.kind !== "command") {
      return failure(invalidInput("approval.dispatch", input.kind, "a command input"));
    }
    const command = input.commandId;
    if (!isApprovalCommand(command)) {
      return failure(
        invalidInput("approval.dispatch", input.commandId, "an approval decision command"),
      );
    }
    const id = input.text;
    if (id === undefined || id.length === 0 || id.length > MAX_APPROVAL_ID_LENGTH) {
      return failure(invalidInput("approval.dispatch", id ?? "missing", "a bounded request ID"));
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

  private nextInstanceToken(): string {
    const used = new Set<string>([
      ...this.snapshot.pending.map((request) => request.instanceToken),
      ...this.snapshot.history.map((record) => record.instanceToken),
    ]);
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const sequence = this.#nextInstance;
      this.#nextInstance += 1n;
      const token = namespacedToken(
        "approval",
        safeTokenFactory(this.#instanceTokenFactory),
        sequence,
      );
      if (!used.has(token)) {
        return token;
      }
    }
    throw new ControllerInputError("approval instance token source did not provide a unique token");
  }
}

function createInitialToken(
  factory: () => string,
  used: ReadonlySet<string>,
  prefix: string,
): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const generated = safeTokenFactory(factory);
    if (isBoundedToken(generated) && !used.has(generated)) return generated;
    const fallback = `${prefix}-initial-${String(attempt)}`;
    if (!used.has(fallback)) return fallback;
  }
  throw new ControllerInputError("approval instance token source did not provide a unique token");
}

function namespacedToken(prefix: string, generated: unknown, sequence: bigint): string {
  const marker = `${prefix}-${sequence.toString(36)}`;
  if (marker.length >= MAX_APPROVAL_ID_LENGTH) {
    throw new ControllerInputError("approval instance token sequence exceeded its bound");
  }
  const source = isBoundedToken(generated) ? generated : "generated";
  const sourceLength = Math.max(1, MAX_APPROVAL_ID_LENGTH - marker.length - 1);
  return `${source.slice(0, sourceLength)}-${marker}`;
}

function safeTokenFactory(factory: () => string): unknown {
  try {
    return factory();
  } catch {
    return undefined;
  }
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
    const request = normalizeRequest(record);
    if (!request.ok || !isDecision(record.decision) || typeof record.revision !== "bigint") {
      throw new ControllerInputError("approval history contains an invalid record");
    }
    if (!isBoundedToken(record.instanceToken)) {
      throw new ControllerInputError("approval history contains an invalid instance token");
    }
    return Object.freeze({
      ...request.value,
      instanceToken: record.instanceToken,
      decision: record.decision,
      revision: record.revision,
    });
  });
}

function normalizeRequest(request: ApprovalRequest): ControllerResult<ApprovalRequest> {
  try {
    if (!isRecord(request)) return malformedApprovalRequest();
    const id = request.id;
    const title = request.title;
    const description = request.description;
    const risk = request.risk;
    const tool = request.tool;
    const details = request.details;
    const instanceToken = request.instanceToken;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.length > MAX_APPROVAL_ID_LENGTH ||
      typeof title !== "string" ||
      title.length === 0 ||
      title.length > MAX_APPROVAL_TEXT_LENGTH ||
      (description !== undefined &&
        (typeof description !== "string" || description.length > MAX_APPROVAL_TEXT_LENGTH)) ||
      (tool !== undefined &&
        (typeof tool !== "string" || tool.length > MAX_APPROVAL_TEXT_LENGTH)) ||
      (details !== undefined &&
        (typeof details !== "string" || details.length > MAX_APPROVAL_TEXT_LENGTH)) ||
      (instanceToken !== undefined &&
        (typeof instanceToken !== "string" || !isBoundedToken(instanceToken))) ||
      (risk !== undefined && (typeof risk !== "string" || !isRisk(risk)))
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

function malformedApprovalRequest(): ControllerResult<ApprovalRequest> {
  return failure(
    invalidInput("approval.request", "unbounded or malformed request", "bounded request fields"),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function boundedMaximum(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new ControllerInputError("approval bounds must be positive integers");
  return Math.min(value, maximum);
}

function isRisk(value: string): value is ApprovalRisk {
  return value === "low" || value === "medium" || value === "high" || value === "critical";
}

function isDecision(value: string): value is ApprovalDecision {
  return value === "approved" || value === "rejected" || value === "deferred";
}

function isBoundedToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_APPROVAL_ID_LENGTH &&
    !/\p{C}/u.test(value)
  );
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
