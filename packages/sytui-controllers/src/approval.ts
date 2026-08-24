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
}

export interface ApprovalRecord extends ApprovalRequest {
  readonly decision: ApprovalDecision;
  readonly revision: bigint;
}

export interface ApprovalQueueOptions {
  readonly pending?: readonly ApprovalRequest[];
  readonly history?: readonly ApprovalRecord[];
  readonly maxPending?: number;
  readonly maxHistory?: number;
}

export interface ApprovalQueueSnapshot extends ControllerSnapshot {
  readonly kind: "approval-queue";
  readonly pending: readonly ApprovalRequest[];
  readonly history: readonly ApprovalRecord[];
  readonly maxPending: number;
  readonly maxHistory: number;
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
  constructor(options: ApprovalQueueOptions = {}) {
    const maxPending = boundedMaximum(
      options.maxPending ?? MAX_APPROVAL_PENDING,
      MAX_APPROVAL_PENDING,
    );
    const maxHistory = boundedMaximum(
      options.maxHistory ?? MAX_APPROVAL_HISTORY,
      MAX_APPROVAL_HISTORY,
    );
    const pending = normalizeRequests(options.pending ?? []).slice(0, maxPending);
    const pendingIds = new Set<string>();
    for (const request of pending) {
      if (pendingIds.has(request.id)) throw new ControllerInputError("approval IDs must be unique");
      pendingIds.add(request.id);
    }
    const history = normalizeHistory(options.history ?? []).slice(-maxHistory);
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
    return this.commitSnapshot(
      "approval.enqueue",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        pending: Object.freeze([...this.snapshot.pending, normalized.value]),
      }),
    );
  }

  decide(id: string, decision: ApprovalDecision): ControllerResult<ApprovalQueueSnapshot> {
    const index = this.snapshot.pending.findIndex((request) => request.id === id);
    if (index < 0)
      return failure(invalidInput("approval.decide", id, "an existing pending request ID"));
    const revision = this.nextRevision();
    const request = this.snapshot.pending[index];
    if (request === undefined)
      return failure(invalidInput("approval.decide", id, "an existing request"));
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

  approve(id: string): ControllerResult<ApprovalQueueSnapshot> {
    return this.decide(id, "approved");
  }

  reject(id: string): ControllerResult<ApprovalQueueSnapshot> {
    return this.decide(id, "rejected");
  }

  defer(id: string): ControllerResult<ApprovalQueueSnapshot> {
    return this.decide(id, "deferred");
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
    const decision =
      command === "approval.approve"
        ? "approved"
        : command === "approval.reject"
          ? "rejected"
          : "deferred";
    const result = this.decide(id, decision);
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
}

function normalizeRequests(requests: readonly ApprovalRequest[]): ApprovalRequest[] {
  return requests.map((request) => {
    const normalized = normalizeRequest(request);
    if (!normalized.ok) throw new ControllerInputError(normalized.error.received.join(" "));
    return normalized.value;
  });
}

function normalizeHistory(history: readonly ApprovalRecord[]): ApprovalRecord[] {
  return history.map((record) => {
    const request = normalizeRequest(record);
    if (!request.ok || !isDecision(record.decision) || typeof record.revision !== "bigint") {
      throw new ControllerInputError("approval history contains an invalid record");
    }
    return Object.freeze({
      ...request.value,
      decision: record.decision,
      revision: record.revision,
    });
  });
}

function normalizeRequest(request: ApprovalRequest): ControllerResult<ApprovalRequest> {
  if (
    typeof request.id !== "string" ||
    request.id.length === 0 ||
    request.id.length > MAX_APPROVAL_ID_LENGTH ||
    typeof request.title !== "string" ||
    request.title.length === 0 ||
    request.title.length > MAX_APPROVAL_TEXT_LENGTH ||
    (request.description !== undefined && request.description.length > MAX_APPROVAL_TEXT_LENGTH) ||
    (request.tool !== undefined && request.tool.length > MAX_APPROVAL_TEXT_LENGTH) ||
    (request.details !== undefined && request.details.length > MAX_APPROVAL_TEXT_LENGTH) ||
    (request.risk !== undefined && !isRisk(request.risk))
  ) {
    return failure(
      invalidInput("approval.request", "unbounded or malformed request", "bounded request fields"),
    );
  }
  return success(
    Object.freeze({
      id: request.id,
      title: request.title,
      ...(request.description === undefined ? {} : { description: request.description }),
      ...(request.risk === undefined ? {} : { risk: request.risk }),
      ...(request.tool === undefined ? {} : { tool: request.tool }),
      ...(request.details === undefined ? {} : { details: request.details }),
    }),
  );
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

function isApprovalCommand(value: string): value is ApprovalCommand {
  return value === "approval.approve" || value === "approval.reject" || value === "approval.defer";
}
