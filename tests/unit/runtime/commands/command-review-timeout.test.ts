import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  createCommandApprovalBoundary,
  type CommandApprovalBoundaryPorts,
  type CommandApprovalCall,
  type CommandApprovalStage,
  type CommandUserApprovalRequest,
  type ExecuteAuthorizedCommand,
  type TrustedCommandApprovalSettings,
} from "../../../../packages/runtime/src/commands/command-approval.ts";
import type {
  ChatReviewerSelection,
  CommandReviewBackends,
  CommandReviewContext,
} from "../../../../packages/runtime/src/commands/command-review.ts";

const execution = Object.freeze({
  profileId: "profile-timeout-fixture",
  runId: "run-timeout-fixture",
  generation: "generation-timeout-fixture",
  configRevision: "config-timeout-fixture",
});

const action = Object.freeze({
  executable: "cat",
  argv: Object.freeze(["notes.txt"]),
  cwd: "/workspace",
  environment: Object.freeze({ LANG: "C" }),
});

const reviewer: ChatReviewerSelection = Object.freeze({
  backend: "chat-judge",
  providerReference: "openai-responses",
  credentialReference: "synthetic-reviewer-reference",
  modelReference: "synthetic-review-model",
});

const settings: TrustedCommandApprovalSettings = Object.freeze({
  revision: execution.configRevision,
  mode: "auto-approve" as const,
  reviewer,
  criteria: Object.freeze({ maximumRisk: "low" as const }),
});

type ReviewerRequest = Parameters<NonNullable<CommandReviewBackends["chat"]>>[1];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function allowedAuthorization() {
  return {
    status: "allowed" as const,
    userApprovalRequired: false,
    authorizedScope: ["workspace commands"],
    evidence: [{ label: "Synthetic grant", value: "Read the selected workspace file." }],
  };
}

function reviewContext(): CommandReviewContext {
  return {
    userRequest: "Read notes.txt.",
    taskObjective: "Inspect the requested workspace note.",
    priorHistory: [],
    localEvidence: [],
    agentRationale: "Read the one requested file.",
  };
}

function allowReview(request: ReviewerRequest): string {
  return JSON.stringify({
    bindings: request.bindings,
    risk: "low",
    authorization: "within-scope",
    decision: "allow",
    rationale: "The bounded read matches the current scope.",
  });
}

function makeHarness() {
  const reviewerStarted = deferred<ReviewerRequest>();
  const reviewerResponse = deferred<string>();
  const reviewerSettled = deferred<void>();
  const approvalRequested = deferred<CommandUserApprovalRequest>();
  const approvalResponse = deferred<unknown>();
  const approvals: CommandUserApprovalRequest[] = [];
  const effects: ExecuteAuthorizedCommand[] = [];
  const authorizationStages: CommandApprovalStage[] = [];

  const ports: CommandApprovalBoundaryPorts<string> = {
    resolveSettings: () => settings,
    currentAuthorization: (_call, stage) => {
      authorizationStages.push(stage);
      return allowedAuthorization();
    },
    readReviewContext: () => reviewContext(),
    requestUserApproval: (request) => {
      approvals.push(request);
      approvalRequested.resolve(request);
      return approvalResponse.promise;
    },
    reviewBackends: {
      chat: (_selection, request) => {
        reviewerStarted.resolve(request);
        return reviewerResponse.promise.finally(() => reviewerSettled.resolve(undefined));
      },
    },
    executeAuthorized: async (input) => {
      effects.push(input);
      return "effect-recorded";
    },
  };

  return {
    boundary: createCommandApprovalBoundary(ports),
    reviewerStarted,
    reviewerResponse,
    reviewerSettled,
    approvalRequested,
    approvalResponse,
    approvals,
    effects,
    authorizationStages,
  };
}

const call: CommandApprovalCall = Object.freeze({
  callId: "command-review-timeout-fixture",
  execution,
  action,
});

describe("command reviewer timeout fallback", () => {
  it("requires the exact human decision after timeout and ignores a late allow", async () => {
    const timeout = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout.signal);
    const harness = makeHarness();
    let reviewRequest: ReviewerRequest | undefined;
    let approvalRequest: CommandUserApprovalRequest | undefined;
    let pending: Promise<unknown> | undefined;

    try {
      pending = harness.boundary.execute(call);
      reviewRequest = await harness.reviewerStarted.promise;
      timeout.abort();
      approvalRequest = await harness.approvalRequested.promise;

      expect(approvalRequest).toMatchObject({
        callId: call.callId,
        execution,
        mode: "auto-approve",
        reason: "review-timeout",
        action: {
          executable: "cat",
          argv: ["notes.txt"],
          cwd: "/workspace",
          environment: [{ key: "LANG", value: "C" }],
        },
      });
      expect(approvalRequest.bindings).toEqual(reviewRequest.bindings);
      expect(harness.effects).toHaveLength(0);

      harness.reviewerResponse.resolve(allowReview(reviewRequest));
      await harness.reviewerSettled.promise;
      await setImmediate();
      expect(harness.effects).toHaveLength(0);

      harness.approvalResponse.resolve({
        status: "denied",
        binding: approvalRequest.bindings.decision,
      });
      const result = await pending;
      expect(result).toMatchObject({ status: "denied", reason: "user-denied" });
      expect(harness.approvals).toHaveLength(1);
      expect(harness.effects).toHaveLength(0);
    } finally {
      timeout.abort();
      harness.reviewerResponse.resolve(reviewRequest ? allowReview(reviewRequest) : "{}");
      harness.approvalResponse.resolve({
        status: "denied",
        binding: approvalRequest?.bindings.decision ?? "cleanup-only",
      });
      try {
        if (reviewRequest) await harness.reviewerSettled.promise;
        if (pending) await pending;
      } finally {
        timeoutSpy.mockRestore();
      }
    }
  });

  it("executes once only after a matching human approval and refreshes authorization", async () => {
    const timeout = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout.signal);
    const harness = makeHarness();
    let reviewRequest: ReviewerRequest | undefined;
    let approvalRequest: CommandUserApprovalRequest | undefined;
    let pending: Promise<unknown> | undefined;

    try {
      pending = harness.boundary.execute(call);
      reviewRequest = await harness.reviewerStarted.promise;
      timeout.abort();
      approvalRequest = await harness.approvalRequested.promise;

      expect(approvalRequest.reason).toBe("review-timeout");
      expect(approvalRequest.callId).toBe(call.callId);
      expect(approvalRequest.execution).toEqual(execution);
      expect(approvalRequest.action).toMatchObject({
        executable: action.executable,
        argv: action.argv,
        cwd: action.cwd,
      });
      expect(approvalRequest.bindings).toEqual(reviewRequest.bindings);
      expect(harness.effects).toHaveLength(0);

      harness.reviewerResponse.resolve(allowReview(reviewRequest));
      await harness.reviewerSettled.promise;
      await setImmediate();
      expect(harness.effects).toHaveLength(0);
      harness.approvalResponse.resolve({
        status: "approved",
        binding: approvalRequest.bindings.decision,
      });

      const result = await pending;
      expect(result).toMatchObject({
        status: "executed",
        decision: { mode: "auto-approve", source: "user" },
      });
      expect(harness.effects).toHaveLength(1);
      expect(harness.effects[0]).toMatchObject({
        callId: call.callId,
        execution,
        action,
        authorization: allowedAuthorization(),
        decision: { mode: "auto-approve", source: "user" },
      });
      expect(harness.authorizationStages).toContain("before-execute");
      expect(
        harness.authorizationStages.filter((stage) => stage === "before-execute"),
      ).toHaveLength(1);
    } finally {
      timeout.abort();
      harness.reviewerResponse.resolve(reviewRequest ? allowReview(reviewRequest) : "{}");
      harness.approvalResponse.resolve({
        status: "denied",
        binding: approvalRequest?.bindings.decision ?? "cleanup-only",
      });
      try {
        if (reviewRequest) await harness.reviewerSettled.promise;
        if (pending) await pending;
      } finally {
        timeoutSpy.mockRestore();
      }
    }
  });

  it("caller abort cancels a hanging review without human fallback or late effects", async () => {
    const timeout = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout.signal);
    const caller = new AbortController();
    const harness = makeHarness();
    let reviewRequest: ReviewerRequest | undefined;
    let pending: Promise<unknown> | undefined;

    try {
      pending = harness.boundary.execute({ ...call, signal: caller.signal });
      reviewRequest = await harness.reviewerStarted.promise;
      caller.abort();

      const result = await pending;
      expect(result).toEqual({ status: "cancelled" });
      expect(harness.approvals).toHaveLength(0);
      expect(harness.effects).toHaveLength(0);

      harness.reviewerResponse.resolve(allowReview(reviewRequest));
      await harness.reviewerSettled.promise;
      await setImmediate();
      expect(result).toEqual({ status: "cancelled" });
      expect(harness.approvals).toHaveLength(0);
      expect(harness.effects).toHaveLength(0);
    } finally {
      caller.abort();
      timeout.abort();
      harness.reviewerResponse.resolve(reviewRequest ? allowReview(reviewRequest) : "{}");
      harness.approvalResponse.resolve({ status: "denied", binding: "cleanup-only" });
      try {
        if (reviewRequest) await harness.reviewerSettled.promise;
        if (pending) await pending;
      } finally {
        timeoutSpy.mockRestore();
      }
    }
  });
});
