import { ownerStateFor, type CommandOwnerState } from "./command-owner-state.ts";
import {
  commandConsentSelectors,
  type GrantClaim,
  type GrantEnforcement,
} from "../service/grants.ts";
import { basename, relative } from "node:path";
import { agentCommandEnvironment, type AgentDirenv } from "../commands/command-env.ts";
import {
  createCommandApprovalBoundary,
  type CommandAction,
  type CommandDecisionReceipt,
  type CommandReviewBackends,
  type CommandReviewContext,
  type CommandAuthorizationSnapshot,
  type TrustedCommandApprovalSettings,
} from "../commands/command-approval.ts";
import { approvalDisplayAction, sanitizeCommandOutput } from "../commands/command-review.ts";
import {
  refusedResult,
  runOwnedCommand,
  startOwnedSession,
  type OwnedSession,
  type OwnedCommandInput,
  type OwnedCommandResult,
} from "../commands/process-runner.ts";
import type { JobManager } from "../commands/jobs.ts";
import { SandboxRefused, sandboxed, sandboxedEnvironment } from "../commands/sandbox.ts";
import { createHandover } from "./command-handover.ts";
import { KEPT_STREAM_BYTES, watchTail } from "./command-tail.ts";
import { todoSessionKey } from "../tools/todo.ts";
import { AGENT_REQUEST_ID } from "../acp/frames.ts";
import { createOriginalStore } from "../artifacts/originals.ts";
import { modelCommandResult } from "./command-model-result.ts";
import type {
  CommandToolCall,
  CommandToolExecutor,
  CommandToolResult,
} from "../agent/file-tool-prepare.ts";
import type { JournalEffect, OpenJournal } from "../storage/journal.ts";
import type { ActivityEvent } from "../../../protocol/src/event-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { createReviewerAccounting } from "../usage/reviewer.ts";
import type { UsageReceiptStore } from "../storage/usage-receipts.ts";
import {
  callDeadlineMs,
  captureApprovalOptions,
  safetyByCall,
  rememberedGrant,
  passedCommandEnvironment,
  PRIVILEGE_ELEVATION_EXECUTABLES,
  relativeWithin,
} from "./command-policy.ts";
import {
  actionForCall,
  operationFor,
  copyExecution,
  decisionForTool,
  makeReviewContext,
  originalResult,
  runResultValue,
  safeRationale,
  sameAction,
  sameExecution,
} from "./command-result.ts";
import {
  type AdmittedSubmission,
  type Authorization,
  type AuthorizationResult,
  type ExecutionOutcome,
  type RuntimeCommandApprovalOptions,
  type RuntimeCommandApprovalPrompt,
  type RuntimeCommandContext,
} from "./command-execution.ts";

export function createCommandTurnExecutor(
  ownerState: CommandOwnerState,
  input: {
    readonly admitted: RuntimeCommandContext;
    /** An isolated child's own copy: commands run there, never inherit a remembered grant, and always ask. */
    readonly isolatedRoot?: string;
    readonly isCurrentOperation?: () => boolean;
    readonly session?: {
      readonly maxPendingStdinBytes: number;
      readonly onStdout: (chunk: Buffer) => void;
      readonly onSession: (session: OwnedSession) => void;
      // A server outlives the command time limit; its owner stops it.
      readonly longLived?: boolean;
    };
    readonly journal: OpenJournal;
    /** Where `background` commands run; without it they are denied. */
    readonly jobs?: {
      readonly manager: JobManager;
      /** Looked up when a job's state changes, since the run's activity stream binds after this. */
      readonly sink: () => ((event: ActivityEvent) => void) | undefined;
    };
    readonly approval: RuntimeCommandApprovalOptions;
    readonly reviewBackends?: CommandReviewBackends;
    readonly grants?: GrantEnforcement;
    readonly usageReceipts?: UsageReceiptStore;
    readonly requestUserApproval: (
      request: RuntimeCommandApprovalPrompt,
      consentAction: CommandAction,
    ) => unknown;
    readonly agentEnvironment?: AgentDirenv;
  },
): CommandToolExecutor {
  const owner = ownerStateFor(ownerState, input.isolatedRoot);
  const admitted = input.admitted;
  const execution = copyExecution(admitted.execution);
  const scope = admitted.admission.scope;
  const conversationScope = Object.freeze({
    ...scope,
    profileId: admitted.admission.profileId,
  });
  const message = admitted.admission.message;
  const requestValue = isRecord(message) ? message["text"] : undefined;
  const request = typeof requestValue === "string" ? requestValue : "";
  const settings = Object.freeze({
    revision: execution.configRevision,
    ...captureApprovalOptions(input.approval),
    // The caller retains admission settings; live authority checks remain separate.
    mode: input.approval?.mode ?? admitted.grantAuthority?.commandApprovalMode ?? "always-ask",
  }) satisfies TrustedCommandApprovalSettings;
  const originalStore = createOriginalStore({
    directory: owner.originalsDirectory,
    scope,
    journal: input.journal,
  });

  const consent = input.grants;
  const authority = admitted.grantAuthority;
  const claims = new Map<string, { claim?: GrantClaim; readonly remembered: boolean }>();
  const secrets = new Map<string, Readonly<Record<string, string>>>();
  const backgroundCalls = new Set<string>();
  const interactiveCalls = new Set<string>();
  /** Seconds a foreground call asked to run for, by call id. */
  const timeoutCalls = new Map<string, number>();
  const nonInteractiveCalls = new Map<string, boolean>();
  const safetyOf = safetyByCall();
  const mustAsk = new Map<string, string>();
  const authorize = (
    call: {
      readonly callId: string;
      readonly execution: AdmittedSubmission["execution"];
      readonly action: CommandAction;
    },
    fresh = false,
  ): AuthorizationResult => {
    if (!sameExecution(execution, call.execution) || input.isCurrentOperation?.() === false) {
      return { status: "denied", reason: "hard-policy" };
    }
    if (process.platform === "win32") return { status: "denied", reason: "hard-policy" };
    if (PRIVILEGE_ELEVATION_EXECUTABLES.has(basename(call.action.executable).toLowerCase())) {
      return { status: "denied", reason: "hard-policy" };
    }
    const safety = safetyOf(call.callId, call.action, fresh);
    if (safety.refusal !== undefined) return { status: "denied", reason: "hard-policy" };
    if (consent) {
      if (!authority) return { status: "denied", reason: "hard-policy" };
      const state = claims.get(call.callId);
      if (
        !state ||
        (state.claim ? !state.claim.unrevoked() : !consent.current(execution.profileId, authority))
      )
        return { status: "denied", reason: "revoked" };
    }
    const matches = owner.grants
      .filter(
        (grant) =>
          grant.executable === call.action.executable &&
          relativeWithin(grant.resolvedDirectory, call.action.cwd),
      )
      .toSorted((left, right) => right.resolvedDirectory.length - left.resolvedDirectory.length);
    const legacy = matches[0];
    const grant = consent
      ? {
          id: `consent:${call.callId}`,
          executable: call.action.executable,
          directory: relative(owner.workspaceRoot, call.action.cwd) || ".",
          resolvedDirectory: call.action.cwd,
          requireUserApproval: false,
        }
      : legacy;
    if (!grant) return { status: "denied", reason: "policy" };
    if (owner.revoked.has(grant.id)) return { status: "denied", reason: "revoked" };
    return {
      status: "allowed",
      authorization: {
        grant,
        action: call.action,
        // A critical command asks a person whatever the mode or any remembered grant says.
        userApprovalRequired:
          safety.critical !== undefined ||
          mustAsk.has(call.callId) ||
          matches.some((candidate) => candidate.requireUserApproval) ||
          (consent !== undefined && claims.get(call.callId)?.remembered !== true),
      },
    };
  };

  const buildContext = async (
    call: CommandToolCall,
    requestId: string,
  ): Promise<CommandReviewContext | undefined> => {
    // A provider's own agent has no model request cut: the reviewer reads the user's message alone.
    if (requestId === AGENT_REQUEST_ID) return makeReviewContext(request, call.why, []);
    try {
      const cut = await input.journal.conversation.readRequestCut(conversationScope, requestId);
      if (!cut) return undefined;
      return makeReviewContext(request, call.why, cut.records);
    } catch {
      return undefined;
    }
  };

  const reusePrior = async (
    call: CommandToolCall,
    requestId: string,
    authorization: Authorization,
    operation: ControlObject,
  ): Promise<CommandToolResult | undefined> => {
    let submission;
    try {
      submission = await input.journal.readSubmission(scope);
    } catch {
      return { status: "reconcile", operation: "command", reason: "outcome-unknown" };
    }
    const prior = submission?.effects.find((effect) => effect.effectId === call.callId);
    if (!prior) return undefined;
    try {
      const verified = await input.journal.recordIntent(scope, call.callId, operation);
      if (
        verified.created ||
        !verified.effect ||
        verified.effect.operationDigest !== prior.operationDigest
      ) {
        return { status: "reconcile", operation: "command", reason: "prior-effect" };
      }
    } catch {
      return { status: "reconcile", operation: "command", reason: "prior-effect" };
    }
    if (prior.outcome !== "completed" || prior.resultSequence === null) {
      return {
        status: "reconcile",
        operation: "command",
        reason: prior.recovery === "outcome-unknown" ? "outcome-unknown" : "prior-effect",
      };
    }
    if (owner.revoked.has(authorization.grant.id)) {
      return { status: "denied", reason: "revoked" };
    }
    let cut;
    try {
      cut = await input.journal.conversation.readRequestCut(conversationScope, requestId);
    } catch {
      return { status: "reconcile", operation: "command", reason: "result-unavailable" };
    }
    if (cut?.records.some((record) => record.effectId === call.callId)) {
      return { status: "reconcile", operation: "command", reason: "prior-effect" };
    }
    const stored = await originalStore.read(prior);
    if (consent && !claims.get(call.callId)?.claim?.unrevoked())
      return { status: "denied", reason: "revoked" };
    if (!isRecord(stored) || !isRecord(stored["operation"]) || !isRecord(stored["result"])) {
      return { status: "reconcile", operation: "command", reason: "result-unavailable" };
    }
    const storedOperation = stored["operation"];
    if (
      storedOperation["kind"] !== operation["kind"] ||
      storedOperation["callId"] !== operation["callId"] ||
      storedOperation["grantId"] !== operation["grantId"] ||
      !sameExecution(execution, storedOperation["execution"]) ||
      !isRecord(storedOperation["action"]) ||
      !isRecord(operation["action"]) ||
      storedOperation["action"]["executable"] !== operation["action"]["executable"] ||
      storedOperation["action"]["cwd"] !== operation["action"]["cwd"] ||
      JSON.stringify(storedOperation["action"]["argv"]) !==
        JSON.stringify(operation["action"]["argv"]) ||
      JSON.stringify(storedOperation["action"]["environment"]) !==
        JSON.stringify(operation["action"]["environment"])
    ) {
      return { status: "reconcile", operation: "command", reason: "prior-effect" };
    }
    if (stored["result"]["background"] === true) {
      const { jobId, startedAt } = stored["result"];
      return typeof jobId === "string" && typeof startedAt === "number"
        ? {
            status: "started",
            operation: "command",
            jobId,
            startedAt,
            decision: { mode: settings.mode, source: "mode" },
          }
        : {
            status: "reconcile",
            operation: "command",
            reason: "result-unavailable",
          };
    }
    const result = originalResult(stored["result"]);
    return result?.status === "completed"
      ? modelCommandResult(result, scope.submissionId, call.callId)
      : { status: "reconcile", operation: "command", reason: "result-unavailable" };
  };

  const executeEffect = async (inputCommand: {
    readonly callId: string;
    readonly execution: AdmittedSubmission["execution"];
    readonly action: CommandAction;
    readonly authorization: CommandAuthorizationSnapshot;
    readonly decision: CommandDecisionReceipt;
    readonly signal?: AbortSignal;
  }): Promise<ExecutionOutcome> => {
    const initial = authorize(inputCommand);
    if (consent && !claims.get(inputCommand.callId)?.claim?.unrevoked())
      return { kind: "command-result", value: { status: "denied", reason: "revoked" } };
    const approvedGrantId = inputCommand.authorization.evidence.find(
      (entry) => entry.label === "Command grant",
    )?.value;
    if (
      initial.status !== "allowed" ||
      initial.authorization.grant.id !== approvedGrantId ||
      !sameAction(initial.authorization.action, inputCommand.action)
    ) {
      return {
        kind: "command-result",
        value: {
          status: "denied",
          reason:
            initial.status === "denied" && initial.reason === "revoked" ? "revoked" : "policy",
        },
      };
    }
    const operation = operationFor(
      inputCommand.callId,
      inputCommand.execution,
      initial.authorization,
    );
    let intent;
    try {
      intent = await input.journal.recordIntent(scope, inputCommand.callId, operation);
    } catch {
      return {
        kind: "command-result",
        value: { status: "reconcile", operation: "command", reason: "outcome-unknown" },
      };
    }
    if (!intent.created || !intent.effect) {
      return {
        kind: "command-result",
        value: { status: "reconcile", operation: "command", reason: "prior-effect" },
      };
    }
    const immediatelyCurrent = authorize(inputCommand);
    if (
      immediatelyCurrent.status !== "allowed" ||
      immediatelyCurrent.authorization.grant.id !== initial.authorization.grant.id
    ) {
      try {
        await input.journal.recordResult(scope, inputCommand.callId, "cancelled");
      } catch {
        return {
          kind: "command-result",
          value: { status: "reconcile", operation: "command", reason: "result-unavailable" },
        };
      }
      return {
        kind: "command-result",
        value: {
          status: "denied",
          reason:
            immediatelyCurrent.status === "denied" && immediatelyCurrent.reason === "revoked"
              ? "revoked"
              : "policy",
        },
      };
    }
    if (inputCommand.signal?.aborted) {
      try {
        await input.journal.recordResult(scope, inputCommand.callId, "cancelled");
      } catch {
        return {
          kind: "command-result",
          value: { status: "reconcile", operation: "command", reason: "result-unavailable" },
        };
      }
      return {
        kind: "command-result",
        value: { status: "reconcile", operation: "command", reason: "prior-effect" },
      };
    }

    const controller = new AbortController();
    const grantId = initial.authorization.grant.id;
    let active = owner.active.get(grantId);
    if (!active) {
      active = new Set();
      owner.active.set(grantId, active);
    }
    active.add(controller);
    const signal =
      inputCommand.signal === undefined
        ? controller.signal
        : AbortSignal.any([inputCommand.signal, controller.signal]);
    let processResult: OwnedCommandResult;
    let limitMs = 0;
    let streaming: OwnedSession | undefined;
    try {
      // Recheck on the effect owner's turn after the journal await; spawn follows synchronously.
      const atSpawn = authorize(inputCommand, true);
      if (consent && !claims.get(inputCommand.callId)?.claim?.unrevoked()) {
        await input.journal.recordResult(scope, inputCommand.callId, "cancelled");
        return { kind: "command-result", value: { status: "denied", reason: "revoked" } };
      }
      if (
        atSpawn.status !== "allowed" ||
        atSpawn.authorization.grant.id !== grantId ||
        signal.aborted
      ) {
        await input.journal.recordResult(scope, inputCommand.callId, "cancelled");
        return {
          kind: "command-result",
          value:
            atSpawn.status === "denied"
              ? {
                  status: "denied",
                  reason: atSpawn.reason === "revoked" ? "revoked" : "policy",
                }
              : { status: "reconcile", operation: "command", reason: "prior-effect" },
        };
      }
      // A command still going after `autoBackgroundMs` moves to the background as a job, under the
      // job time limit; a call that named its own timeout keeps it and never moves.
      const deadlineMs = callDeadlineMs(
        timeoutCalls.get(inputCommand.callId),
        owner.limits.deadlineMs,
      );
      const autoMs = input.jobs?.manager.limits.autoBackgroundMs ?? 0;
      const auto =
        input.jobs !== undefined &&
        !input.session &&
        !backgroundCalls.has(inputCommand.callId) &&
        !timeoutCalls.has(inputCommand.callId) &&
        autoMs > 0 &&
        autoMs < deadlineMs;
      const handover = auto
        ? createHandover(input.jobs?.manager, controller.signal, inputCommand.signal)
        : undefined;
      const runnerInput: OwnedCommandInput = {
        ...sandboxed(atSpawn.authorization.action, owner.workspaceRoot),
        cwd: atSpawn.authorization.action.cwd,
        env: sandboxedEnvironment({
          ...(await agentCommandEnvironment(
            nonInteractiveCalls.get(inputCommand.callId),
            atSpawn.authorization.action.cwd,
            input.agentEnvironment,
            signal,
          )),
          ...passedCommandEnvironment(owner.workspaceRoot),
          ...atSpawn.authorization.action.environment,
          ...secrets.get(inputCommand.callId),
        }),
        signal: handover?.signal ?? signal,
        deadlineMs:
          auto && input.jobs
            ? Math.max(deadlineMs, input.jobs.manager.limits.deadlineMs)
            : deadlineMs,
        ...(handover === undefined
          ? {}
          : { onStdout: handover.observe("stdout"), onStderr: handover.observe("stderr") }),
        ...watchTail(
          handover,
          input.journal,
          scope.submissionId,
          inputCommand.callId,
          owner.redact,
        ),
        maxStdoutBytes: Math.min(owner.limits.maxStdoutBytes, KEPT_STREAM_BYTES),
        maxStderrBytes: Math.min(owner.limits.maxStderrBytes, KEPT_STREAM_BYTES),
        cleanupBudgetMs: owner.limits.cleanupBudgetMs,
        terminationGraceMs: owner.limits.terminationGraceMs,
        ...(owner.registry === undefined ? {} : { registry: owner.registry }),
      };
      limitMs = runnerInput.deadlineMs ?? deadlineMs;
      if (backgroundCalls.has(inputCommand.callId) && input.jobs) {
        return await startBackground({
          jobs: input.jobs,
          inputCommand,
          effect: intent.effect,
          operation,
          runnerInput,
          grantId,
        });
      }
      if (input.session) {
        streaming = startOwnedSession({
          ...runnerInput,
          ...(input.session.longLived ? { deadlineMs: 2_147_483_647 } : {}),
          maxPendingStdinBytes: input.session.maxPendingStdinBytes,
          onStdout: input.session.onStdout,
        });
        input.session.onSession(streaming);
        processResult = await streaming.completed;
      } else if (auto && input.jobs && handover !== undefined) {
        const jobs = input.jobs;
        const running = runOwnedCommand(runnerInput);
        const first = await handover.race(running, autoMs);
        if (first === "slow") {
          return await startBackground({
            jobs: input.jobs,
            inputCommand,
            effect: intent.effect,
            operation,
            runnerInput,
            grantId,
            adopted: {
              stop: () => handover.stop(),
              attach: (jobId, finish) => handover.attach(jobs.manager, jobId, running, finish),
            },
          });
        }
        processResult = first;
      } else processResult = await runOwnedCommand(runnerInput);
    } catch (error) {
      await streaming?.stop();
      if (!(error instanceof SandboxRefused))
        return {
          kind: "command-result",
          value: { status: "reconcile", operation: "command", reason: "outcome-unknown" },
        };
      processResult = refusedResult(error.message);
    } finally {
      active.delete(controller);
      if (active.size === 0) owner.active.delete(grantId);
    }

    const completed = runResultValue(processResult, inputCommand.decision, limitMs, owner.redact);
    if (completed) {
      try {
        await originalStore.capture(intent.effect, {
          operation,
          result: completed as unknown as ControlObject,
        });
        const receipt = await input.journal.recordResult(scope, inputCommand.callId, "completed");
        if (receipt.effect?.outcome !== "completed" || receipt.effect.resultSequence === null) {
          throw new Error("command result receipt is unavailable");
        }
        const claim = claims.get(inputCommand.callId)?.claim;
        if (claim) owner.originalClaims.set(receipt.effect.operationDigest, claim);
      } catch {
        return {
          kind: "command-result",
          value: { status: "reconcile", operation: "command", reason: "result-unavailable" },
        };
      }
      if (
        owner.revoked.has(grantId) ||
        (consent && !claims.get(inputCommand.callId)?.claim?.unrevoked())
      ) {
        return {
          kind: "command-result",
          value: { status: "reconcile", operation: "command", reason: "prior-effect" },
        };
      }
      return {
        kind: "command-result",
        value: modelCommandResult(completed, scope.submissionId, inputCommand.callId),
      };
    }

    // Nothing was started, so the outcome is known whatever stopped it.
    if (processResult.cleanup.status === "not_started") {
      const stdout = sanitizeCommandOutput(
        processResult.stdout.toString("utf8"),
        true,
        owner.redact,
      );
      const stderr = sanitizeCommandOutput(
        processResult.stderr.toString("utf8"),
        true,
        owner.redact,
      );
      const failed: CommandToolResult = Object.freeze({
        status: "failed",
        operation: "command",
        reason: processResult.status === "spawn_error" ? "spawn-error" : "runner-rejected",
        stdout: stdout.text,
        stderr: stderr.text,
        stdoutRedacted: stdout.redacted,
        stderrRedacted: stderr.redacted,
        stdoutTransformed: stdout.transformed,
        stderrTransformed: stderr.transformed,
        stdoutTruncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        cleanup: { status: "not_started" as const, scope: "none" as const },
        decision: { mode: inputCommand.decision.mode, source: inputCommand.decision.source },
      });
      try {
        await input.journal.recordResult(scope, inputCommand.callId, "failed");
        return { kind: "command-result", value: failed };
      } catch {
        return {
          kind: "command-result",
          value: { status: "reconcile", operation: "command", reason: "result-unavailable" },
        };
      }
    }
    const stdout = sanitizeCommandOutput(processResult.stdout.toString("utf8"), true, owner.redact);
    const stderr = sanitizeCommandOutput(processResult.stderr.toString("utf8"), true, owner.redact);
    const captured = {
      stdout: stdout.text,
      stderr: stderr.text,
      stdoutRedacted: stdout.redacted,
      stderrRedacted: stderr.redacted,
      stdoutTransformed: stdout.transformed,
      stderrTransformed: stderr.transformed,
      stdoutTruncated: processResult.stdoutTruncated || stdout.truncated,
      stderrTruncated: processResult.stderrTruncated || stderr.truncated,
    };
    try {
      await originalStore.capture(intent.effect, {
        operation,
        result: {
          status: "partial",
          operation: "command",
          captureStatus: "partial",
          reason: processResult.status,
          exitCode: processResult.exitCode,
          signal: processResult.signal,
          ...captured,
          cleanup: processResult.cleanup as unknown as ControlObject,
          decision: decisionForTool(inputCommand.decision) as unknown as ControlObject,
        },
      });
      const claim = claims.get(inputCommand.callId)?.claim;
      if (claim) owner.originalClaims.set(intent.effect.operationDigest, claim);
    } catch {
      return {
        kind: "command-result",
        value: { status: "reconcile", operation: "command", reason: "result-unavailable" },
      };
    }
    return {
      kind: "command-result",
      value: {
        status: "reconcile",
        operation: "command",
        reason: "outcome-unknown",
        partial: { ...captured, cleanup: processResult.cleanup },
      },
    };
  };

  const startBackground = async (started: {
    readonly jobs: NonNullable<typeof input.jobs>;
    readonly inputCommand: Parameters<typeof executeEffect>[0];
    readonly effect: JournalEffect;
    readonly operation: ControlObject;
    readonly runnerInput: OwnedCommandInput;
    readonly grantId: string;
    /** A foreground command that ran too long: its process is the job, and `attach` feeds the job from it. */
    readonly adopted?: {
      readonly stop: () => void;
      readonly attach: (jobId: string, finish: () => void) => void;
    };
  }): Promise<ExecutionOutcome> => {
    const { jobs, inputCommand, runnerInput, grantId, adopted } = started;
    const revoked = new AbortController();
    const live = owner.active.get(grantId) ?? new Set<AbortController>();
    owner.active.set(grantId, live);
    live.add(revoked);
    const { callId, action, decision } = inputCommand;
    const display = approvalDisplayAction(action);
    const argv = Array.isArray(display["argv"]) ? display["argv"] : [];
    const sessionKey = todoSessionKey(scope.identity);
    const release = () => {
      live.delete(revoked);
      if (live.size === 0 && owner.active.get(grantId) === live) owner.active.delete(grantId);
    };
    const common = {
      sessionKey,
      scope: { clientId: scope.clientId, submissionId: scope.submissionId },
      callId,
      label: [basename(action.executable), ...argv.map(String)].join(" ").slice(0, 512),
      sink: jobs.sink(),
    };
    const job = adopted
      ? jobs.manager.startExternal({ ...common, stop: adopted.stop })
      : jobs.manager.start({
          ...common,
          interactive: interactiveCalls.has(callId),
          command: {
            executable: runnerInput.executable,
            argv: runnerInput.argv,
            cwd: runnerInput.cwd,
            env: runnerInput.env,
            ...(runnerInput.terminationGraceMs === undefined
              ? {}
              : { terminationGraceMs: runnerInput.terminationGraceMs }),
            ...(runnerInput.cleanupBudgetMs === undefined
              ? {}
              : { cleanupBudgetMs: runnerInput.cleanupBudgetMs }),
          },
          // A revoked grant stops the commands it allowed, background ones included.
          onEnd: release,
        });
    if (job && adopted) adopted.attach(job.jobId, release);
    const record = async (outcome: "completed" | "failed" | "cancelled"): Promise<boolean> => {
      try {
        await input.journal.recordResult(scope, callId, outcome);
        return true;
      } catch {
        return false;
      }
    };
    if (!job) {
      live.delete(revoked);
      if (adopted) adopted.stop();
      const limit = jobs.manager.limits.maxRunning;
      const ok = await record("failed");
      return {
        kind: "command-result",
        value: ok
          ? {
              status: "failed",
              operation: "command",
              reason: "runner-rejected",
              stdout: "",
              stderr: `${limit} background jobs are already running; wait for one to end or cancel it first.`,
              stdoutRedacted: false,
              stderrRedacted: false,
              stdoutTransformed: false,
              stderrTransformed: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              cleanup: { status: "not_started", scope: "none" },
              decision: { mode: decision.mode, source: decision.source },
            }
          : { status: "reconcile", operation: "command", reason: "result-unavailable" },
      };
    }
    revoked.signal.addEventListener("abort", () => jobs.manager.cancel(sessionKey, job.jobId), {
      once: true,
    });
    try {
      // The transcript card reads the command back from this original; its output is where the job is.
      await originalStore.capture(started.effect, {
        operation: started.operation,
        result: {
          status: "partial",
          operation: "command",
          captureStatus: "partial",
          reason: "background",
          background: true,
          jobId: job.jobId,
          startedAt: job.startedAt,
          exitCode: null,
          signal: null,
          stdout: `Started in the background as job ${job.jobId}.\n`,
          stderr: "",
          stdoutRedacted: false,
          stderrRedacted: false,
          stdoutTransformed: false,
          stderrTransformed: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          cleanup: { status: "not_started", scope: "none", signalSent: null },
          decision: decisionForTool(decision) as unknown as ControlObject,
        },
      });
      const receipt = await input.journal.recordResult(scope, callId, "completed");
      const claim = claims.get(callId)?.claim;
      if (claim && receipt.effect) owner.originalClaims.set(receipt.effect.operationDigest, claim);
    } catch {
      jobs.manager.cancel(sessionKey, job.jobId);
      return {
        kind: "command-result",
        value: { status: "reconcile", operation: "command", reason: "result-unavailable" },
      };
    }
    return {
      kind: "command-result",
      value: {
        status: "started",
        operation: "command",
        jobId: job.jobId,
        startedAt: job.startedAt,
        decision: { mode: decision.mode, source: decision.source },
      },
    };
  };

  /** With `allowed`, only the permission check runs: that value is returned where the command would start. */
  const run = async <Allowed = never>(
    { call, requestId, signal }: Parameters<CommandToolExecutor["execute"]>[0],
    allowed?: Allowed,
  ): Promise<CommandToolResult | Allowed> => {
    const prepared = actionForCall(call, owner.workspaceRoot);
    if (prepared.status === "refused")
      return prepared.detail === undefined
        ? { status: "denied", reason: "policy" }
        : { status: "denied", reason: "policy", detail: prepared.detail };
    const action = prepared.action;
    if (call.nonInteractive !== undefined)
      nonInteractiveCalls.set(call.callId, call.nonInteractive);
    if (call.background !== true && call.timeoutSeconds !== undefined)
      timeoutCalls.set(call.callId, call.timeoutSeconds);
    if (call.background === true) {
      if (!input.jobs) return { status: "denied", reason: "policy" };
      backgroundCalls.add(call.callId);
      if (call.interactive === true) interactiveCalls.add(call.callId);
    }
    const safety = safetyOf(call.callId, action, true);
    if (safety.refusal !== undefined)
      return { status: "denied", reason: "policy", detail: safety.refusal };
    if (consent) {
      if (!authority) return { status: "denied", reason: "policy" };
      const selector = commandConsentSelectors(action, owner.workspaceRoot)[0];
      if (!selector || selector.family !== "command" || selector.mode !== "exact")
        return { status: "denied", reason: "policy" };
      const claim =
        input.isolatedRoot === undefined
          ? rememberedGrant(consent, authority, execution, owner.workspaceRoot, action)
          : undefined;
      claims.set(call.callId, { ...(claim ? { claim } : {}), remembered: claim !== undefined });
    }
    const initialAuthorization = authorize({ callId: call.callId, execution, action });
    if (initialAuthorization.status !== "allowed") {
      return {
        status: "denied",
        reason: initialAuthorization.reason === "revoked" ? "revoked" : "policy",
      };
    }
    const operation = operationFor(call.callId, execution, initialAuthorization.authorization);
    const priorResult =
      allowed !== undefined
        ? undefined
        : await reusePrior(call, requestId, initialAuthorization.authorization, operation);
    if (priorResult) return priorResult;
    const personMustDecide = mustAsk.get(call.callId);
    const critical = personMustDecide ?? safety.critical;
    const rationale =
      (input.isolatedRoot === undefined
        ? ""
        : `Runs in an isolated agent's own copy, ${input.isolatedRoot}, not in your files. `) +
      (critical === undefined ? "" : `Critical command, always asks: it ${critical}. `) +
      safeRationale(call.why, owner.workspaceRoot);
    const selectedBackends = input.reviewBackends ?? owner.reviewBackends;
    const chat = selectedBackends?.chat;
    const reviewBackends = chat
      ? {
          ...selectedBackends,
          chat: (
            selection: Parameters<typeof chat>[0],
            reviewRequest: Parameters<typeof chat>[1],
          ) =>
            chat(selection, {
              ...reviewRequest,
              accounting: createReviewerAccounting({
                journal: input.journal,
                scope,
                callId: call.callId,
                execution,
                store: input.usageReceipts,
              }),
            }),
        }
      : selectedBackends;
    let denialNote: string | undefined;
    const boundary = createCommandApprovalBoundary<CommandToolResult | Allowed>({
      hasPersistentConsent: (current) =>
        claims.get(current.callId)?.remembered === true &&
        claims.get(current.callId)?.claim?.unrevoked() === true,
      resolveSettings: (identity) => (sameExecution(execution, identity) ? settings : undefined),
      currentAuthorization: (current) => {
        const resolved = authorize(current);
        if (resolved.status === "denied") return resolved;
        return Object.freeze({
          status: "allowed" as const,
          userApprovalRequired: resolved.authorization.userApprovalRequired,
          authorizedScope: Object.freeze([
            `Executable: ${resolved.authorization.grant.executable}`,
            `Working directory: ${resolved.authorization.grant.directory}`,
          ]),
          evidence: Object.freeze([
            Object.freeze({ label: "Command grant", value: resolved.authorization.grant.id }),
            Object.freeze({
              label: "Command directory",
              value: resolved.authorization.grant.directory,
            }),
          ]),
        });
      },
      readReviewContext: async () => {
        const context = await buildContext(call, requestId);
        if (!context) throw new Error("command review context is unavailable");
        return context;
      },
      requestUserApproval: async (approval) => {
        // Nobody is there to answer: a command outside the pre-approved grants is refused.
        if (consent?.unattended) return { status: "denied", binding: approval.bindings.decision };
        // Read before asking: grants saved earlier in this turn must not void this answer.
        const asked = await consent?.capture(execution.profileId);
        const response = await input.requestUserApproval(
          {
            ...approval,
            rationale,
            grantId: initialAuthorization.authorization.grant.id,
            // Every critical reason, so no client offers a grant that would not be honoured.
            ...(critical !== undefined && { personMustDecide: critical }),
            ...(input.isolatedRoot !== undefined && { isolatedRoot: owner.workspaceRoot }),
          },
          initialAuthorization.authorization.action,
        );
        if (isRecord(response) && typeof response["note"] === "string") {
          denialNote = response["note"];
          // The boundary accepts only the status and binding; the note travels in the denial.
          if (!consent) return { status: response["status"], binding: response["binding"] };
        }
        if (!consent) return response;
        if (
          !isRecord(response) ||
          response["status"] !== "approved" ||
          typeof response["approvalId"] !== "string" ||
          !authority ||
          !asked
        )
          return {
            status: "denied",
            binding: approval.bindings.decision,
          };
        const claim = await consent.approved(
          execution.profileId,
          asked,
          response["approvalId"],
          execution,
          approval.bindings.decision,
        );
        const state = claims.get(call.callId);
        if (!claim || !state) return { status: "denied", binding: approval.bindings.decision };
        state.claim = claim;
        return { status: "approved", binding: response["binding"] };
      },
      ...(reviewBackends === undefined ? {} : { reviewBackends }),
      executeAuthorized:
        allowed !== undefined
          ? async () => allowed
          : async (command) => (await executeEffect(command)).value,
    });
    if (call.secretEnvironment !== undefined) secrets.set(call.callId, call.secretEnvironment);
    let result;
    try {
      result = await boundary.execute({
        callId: call.callId,
        execution,
        action,
        ...(signal === undefined ? {} : { signal }),
      });
    } finally {
      secrets.delete(call.callId);
    }
    if (result.status === "executed") return result.result;
    // Cancelled means the stop came at the approval boundary: the command never started.
    if (result.status === "cancelled") return { status: "denied", reason: "stopped" };
    if (result.status !== "denied") {
      return { status: "reconcile", operation: "command", reason: "outcome-unknown" };
    }
    if (result.reason === "approval-unavailable") {
      return { status: "reconcile", operation: "command", reason: "prior-effect" };
    }
    if (result.reason !== "user-denied") return { status: "denied", reason: "policy" };
    // The conversation only accepts an approval refusal that cites a receipt.
    try {
      await input.journal.recordIntent(scope, call.callId, operation);
      await input.journal.recordResult(scope, call.callId, "cancelled");
    } catch {
      return { status: "reconcile", operation: "command", reason: "result-unavailable" };
    }
    return {
      status: "denied",
      reason: "approval",
      ...(denialNote === undefined ? {} : { detail: `You denied this and said: ${denialNote}` }),
    };
  };
  return Object.freeze({
    execute: (call: Parameters<CommandToolExecutor["execute"]>[0]) => run(call),
    decide: async (asked: Parameters<NonNullable<CommandToolExecutor["decide"]>>[0]) => {
      if (asked.personMustDecide !== undefined)
        mustAsk.set(asked.call.callId, asked.personMustDecide);
      return (await run(asked, { status: "allowed" } as const)).status === "allowed";
    },
  });
}
