import type { GrantClaim } from "../service/grants.ts";
import { basename, isAbsolute, relative, resolve } from "node:path";
import type {
  CommandAction,
  CommandApprovalMode,
  CommandReviewBackends,
  CommandReviewCriteria,
  CommandReviewerSelection,
  CommandUserApprovalRequest,
} from "../commands/command-approval.ts";
import { approvalDisplayAction } from "../commands/command-review.ts";
import type { OwnedCommandResult } from "../commands/process-runner.ts";
import { isExpiredOriginal } from "../artifacts/originals.ts";
import type {
  CommandToolCall,
  CommandToolExecutor,
  CommandToolResult,
} from "../agent/file-tool-prepare.ts";
import type { ClientSubmitResult } from "./client-submit.ts";
import { matchesJournalOperation, type JournalEffect } from "../storage/journal.ts";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import {
  captureApprovalOptions,
  captureGrants,
  captureLimits,
  exactDataKeys,
  isPlainRecord,
  relativeWithin,
  text,
  PRIVILEGE_ELEVATION_EXECUTABLES,
} from "./command-policy.ts";
import { commandOperation, copyExecution, originalResult, safeOutput } from "./command-result.ts";
import { createCommandTurnExecutor } from "./command-turn-executor.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

export type { CommandApprovalMode } from "../commands/command-approval.ts";

export type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

/** Actual admitted model or user-control operation; neither carrier grants authority. */
export type RuntimeCommandContext = Pick<AdmittedSubmission, "execution" | "grantAuthority"> & {
  readonly admission: Pick<AdmittedSubmission["admission"], "scope" | "profileId" | "message">;
};

export interface RuntimeCommandGrant {
  readonly id: string;
  /** One exact canonical executable, never a PATH lookup or shell command. */
  readonly executable: string;
  /** Workspace-relative working-directory root. */
  readonly directory: string;
  /** This grant remains human-gated in Auto-approve and Approve all when true. */
  readonly requireUserApproval?: boolean;
}

export interface RuntimeCommandLimits {
  readonly deadlineMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly cleanupBudgetMs?: number;
  readonly terminationGraceMs?: number;
}

export interface RuntimeCommandApprovalOptions {
  readonly mode?: CommandApprovalMode;
  readonly reviewer?: CommandReviewerSelection;
  readonly criteria?: CommandReviewCriteria;
}

export interface RuntimeCommandPolicy {
  readonly grants?: readonly RuntimeCommandGrant[];
  readonly approval?: RuntimeCommandApprovalOptions;
  readonly limits?: RuntimeCommandLimits;
  readonly reviewBackends?: CommandReviewBackends;
}

export interface RuntimeCommandApprovalPrompt extends CommandUserApprovalRequest {
  readonly rationale: string;
  readonly grantId: string;
  /** Set when the command runs in an isolated agent's own copy. */
  readonly isolatedRoot?: string;
  /** Why only a person may answer, when the command itself does not show it. */
  readonly personMustDecide?: string;
}

interface RuntimeCommandGrantSummary {
  readonly id: string;
  readonly executable: string;
  readonly directory: string;
  readonly requireUserApproval: boolean;
  readonly revoked: boolean;
}

export interface RuntimeCommandSettingsSummary {
  readonly mode: CommandApprovalMode;
  readonly reviewer?: {
    readonly provider: CommandReviewerSelection["providerReference"];
    readonly model: string;
  };
  readonly grants: readonly RuntimeCommandGrantSummary[];
}

export interface RuntimeCommandResultProjection {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly callId: string;
  readonly execution: CommandUserApprovalRequest["execution"];
  readonly status: "completed" | "failed" | "denied" | "reconcile";
  readonly action: Readonly<Record<string, unknown>>;
  readonly reason?: string;
  /** Why a stopped command was stopped, when the runner said (for example "stopped: no output for 20 s"). */
  readonly note?: string;
  readonly stdout?: {
    readonly text: string;
    readonly redacted: boolean;
    readonly transformed: boolean;
    readonly truncated: boolean;
  };
  readonly stderr?: {
    readonly text: string;
    readonly redacted: boolean;
    readonly transformed: boolean;
    readonly truncated: boolean;
  };
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly cleanup?:
    | OwnedCommandResult["cleanup"]
    | Extract<CommandToolResult, { status: "failed" }>["cleanup"];
  readonly decision?:
    | Extract<CommandToolResult, { status: "completed" }>["decision"]
    | Extract<CommandToolResult, { status: "failed" }>["decision"];
}

export interface CapturedGrant extends RuntimeCommandGrant {
  readonly requireUserApproval: boolean;
  readonly resolvedDirectory: string;
}

export interface NormalizedLimits {
  readonly deadlineMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
  readonly cleanupBudgetMs: number;
  readonly terminationGraceMs: number;
}

export interface Authorization {
  readonly grant: CapturedGrant;
  readonly userApprovalRequired: boolean;
  readonly action: CommandAction;
}

export type AuthorizationResult =
  | { readonly status: "denied"; readonly reason: "policy" | "revoked" | "hard-policy" | "stopped" }
  | { readonly status: "allowed"; readonly authorization: Authorization };

export interface ExecutionOutcome {
  readonly kind: "command-result";
  readonly value: CommandToolResult;
}

type CapturedStreams = Pick<
  Extract<CommandToolResult, { readonly status: "failed" }>,
  | "stdout"
  | "stderr"
  | "stdoutRedacted"
  | "stderrRedacted"
  | "stdoutTransformed"
  | "stderrTransformed"
  | "stdoutTruncated"
  | "stderrTruncated"
>;

function safeStreams(source: CapturedStreams, workspaceRoot: string) {
  return {
    stdout: safeOutput(source.stdout, workspaceRoot, {
      redacted: source.stdoutRedacted,
      transformed: source.stdoutTransformed,
      truncated: source.stdoutTruncated,
    }),
    stderr: safeOutput(source.stderr, workspaceRoot, {
      redacted: source.stderrRedacted,
      transformed: source.stderrTransformed,
      truncated: source.stderrTruncated,
    }),
  };
}

export function projectRuntimeCommandResult(input: {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly call: CommandToolCall;
  readonly execution: CommandUserApprovalRequest["execution"];
  /** A started background job has no result to project; its `job.updated` events stand for it. */
  readonly result: Exclude<CommandToolResult, { readonly status: "started" }>;
  readonly workspaceRoot: string;
}): RuntimeCommandResultProjection {
  const action = approvalDisplayAction({
    executable: input.call.executable,
    argv: input.call.argv,
    cwd: input.call.cwd,
    environment: Object.freeze({}),
  });
  const common = {
    identity: Object.freeze({ ...input.identity }),
    submissionId: input.submissionId,
    callId: input.call.callId,
    execution: copyExecution(input.execution),
    action,
  };
  const result = input.result;
  if (result.status === "completed") {
    return Object.freeze({
      ...common,
      status: "completed",
      ...safeStreams(result, input.workspaceRoot),
      exitCode: result.exitCode,
      signal: result.signal,
      cleanup: result.cleanup,
      decision: result.decision,
    });
  }
  if (result.status === "failed") {
    return Object.freeze({
      ...common,
      status: "failed",
      reason: result.reason,
      ...safeStreams(result, input.workspaceRoot),
      cleanup: result.cleanup,
      decision: result.decision,
    });
  }
  if (result.status === "denied") {
    return Object.freeze({ ...common, status: "denied", reason: result.reason });
  }
  return Object.freeze({
    ...common,
    status: "reconcile",
    reason: result.reason,
    ...(result.partial === undefined
      ? {}
      : {
          ...safeStreams(result.partial, input.workspaceRoot),
          cleanup: result.partial.cleanup,
          ...(result.partial.note === undefined ? {} : { note: result.partial.note }),
        }),
  });
}

export class RuntimeCommandExecutionOwner {
  readonly #workspaceRoot: string;
  readonly #originalsDirectory: string;
  readonly #grants: readonly CapturedGrant[];
  readonly #revoked = new Set<string>();
  readonly #active = new Map<string, Set<AbortController>>();
  readonly #originalClaims = new Map<string, GrantClaim>();
  readonly #limits: NormalizedLimits;
  readonly #reviewBackends: CommandReviewBackends | undefined;
  readonly #registry: string | undefined;
  readonly #redact: ((text: string) => string) | undefined;

  constructor(input: {
    readonly workspaceRoot: string;
    readonly originalsDirectory: string;
    /** Where running commands are listed so a later runtime can reap them if this one is killed. */
    readonly registry?: string;
    readonly policy?: RuntimeCommandPolicy;
    /** Masks the session's secrets in what a command printed. */
    readonly redact?: (text: string) => string;
  }) {
    this.#workspaceRoot = realPath(input.workspaceRoot);
    this.#originalsDirectory = resolve(input.originalsDirectory);
    this.#registry = input.registry;
    this.#redact = input.redact;
    const policy = input.policy ?? {};
    if (
      !isPlainRecord(policy) ||
      !exactDataKeys(policy, [], ["grants", "approval", "limits", "reviewBackends"])
    ) {
      throw new TypeError("runtime command policy is invalid");
    }
    this.#grants = captureGrants(policy["grants"], this.#workspaceRoot);
    this.#limits = captureLimits(policy["limits"]);
    this.#reviewBackends = policy["reviewBackends"] as CommandReviewBackends | undefined;
  }

  /** The wall-clock limit every command runs under. */
  get commandTimeoutMs(): number {
    return this.#limits.deadlineMs;
  }

  approvalOptions(value: unknown): RuntimeCommandApprovalOptions {
    return captureApprovalOptions(value);
  }

  settingsSummary(approval: RuntimeCommandApprovalOptions): RuntimeCommandSettingsSummary {
    return Object.freeze({
      mode: approval.mode ?? "always-ask",
      ...(approval.reviewer === undefined
        ? {}
        : {
            reviewer: Object.freeze({
              provider: approval.reviewer.providerReference,
              model: approval.reviewer.modelReference,
            }),
          }),
      grants: Object.freeze(
        this.#grants.map((grant) =>
          Object.freeze({
            id: grant.id,
            executable: grant.executable,
            directory: grant.directory,
            requireUserApproval: grant.requireUserApproval,
            revoked: this.#revoked.has(grant.id),
          }),
        ),
      ),
    });
  }

  revokeGrant(id: string): boolean {
    const grant = this.#grants.find((candidate) => candidate.id === id);
    if (!grant || this.#revoked.has(id)) return false;
    this.#revoked.add(id);
    for (const controller of this.#active.get(id) ?? []) controller.abort();
    return true;
  }

  retainedOriginal(input: {
    readonly value: unknown;
    readonly effect: JournalEffect;
    readonly profileId: string;
  }): { readonly operation: ControlObject; readonly isCurrent: () => boolean } | undefined {
    try {
      const { value, effect } = input;
      if (!isPlainRecord(value) || !exactDataKeys(value, ["operation", "result"])) return undefined;
      const operation = value["operation"];
      if (
        !isPlainRecord(operation) ||
        (!isExpiredOriginal(value as ControlObject) && !originalResult(value["result"])) ||
        (effect.outcome !== "completed" &&
          !(
            effect.outcome === null &&
            isRecord(value["result"]) &&
            value["result"]["captureStatus"] === "partial"
          )) ||
        operation["kind"] !== "direct-command" ||
        operation["callId"] !== effect.effectId
      )
        return undefined;
      const storedExecution = operation["execution"];
      const storedAction = operation["action"];
      if (
        !isPlainRecord(storedExecution) ||
        !isPlainRecord(storedAction) ||
        storedExecution["profileId"] !== input.profileId ||
        !Array.isArray(storedAction["argv"]) ||
        !storedAction["argv"].every((arg) => typeof arg === "string" && !arg.includes("\0"))
      )
        return undefined;
      const execution = {
        profileId: input.profileId,
        runId: text(storedExecution["runId"], "run id"),
        generation: text(storedExecution["generation"], "generation"),
        configRevision: text(storedExecution["configRevision"], "configuration revision"),
      };
      const executable = text(storedAction["executable"], "command executable", 8 * 1024);
      const cwd = text(storedAction["cwd"], "command working directory", 8 * 1024);
      if (
        !isAbsolute(executable) ||
        resolve(executable) !== executable ||
        !isAbsolute(cwd) ||
        resolve(cwd) !== cwd ||
        !relativeWithin(this.#workspaceRoot, cwd)
      )
        return undefined;
      // Stored originals describe past effects; producer paths need not still exist.
      const action: CommandAction = {
        executable,
        argv: storedAction["argv"],
        cwd,
        environment: {},
      };
      const consentBound = operation["grantId"] === `consent:${effect.effectId}`;
      const claim = consentBound ? this.#originalClaims.get(effect.operationDigest) : undefined;
      if (consentBound && !claim?.current()) return undefined;
      const ceiling = this.#grants.find(
        (candidate) =>
          candidate.executable === action.executable &&
          relativeWithin(candidate.resolvedDirectory, action.cwd),
      );
      const grant = consentBound
        ? {
            id: `consent:${effect.effectId}`,
            executable: action.executable,
            directory: relative(this.#workspaceRoot, action.cwd) || ".",
            resolvedDirectory: action.cwd,
            requireUserApproval: false,
          }
        : this.#grants.find((candidate) => candidate.id === operation["grantId"]);
      if (
        !grant ||
        this.#revoked.has(grant.id) ||
        (consentBound && ceiling !== undefined && this.#revoked.has(ceiling.id)) ||
        grant.executable !== action.executable ||
        !relativeWithin(grant.resolvedDirectory, action.cwd) ||
        PRIVILEGE_ELEVATION_EXECUTABLES.has(basename(action.executable).toLowerCase())
      )
        return undefined;
      const expected = commandOperation({ callId: effect.effectId, execution, grant, action });
      if (
        !matchesJournalOperation(effect, operation as ControlObject) ||
        !matchesJournalOperation(effect, expected)
      )
        return undefined;
      return {
        operation: expected,
        isCurrent: () =>
          !this.#revoked.has(grant.id) &&
          (!consentBound ||
            (claim?.current() === true &&
              (ceiling === undefined || !this.#revoked.has(ceiling.id)))),
      };
    } catch {
      return undefined;
    }
  }

  /** Whether a configured grant has a person asked about this command each time. */
  holdsForPerson(action: CommandAction): boolean {
    return this.#grants.some(
      (grant) =>
        grant.requireUserApproval &&
        grant.executable === action.executable &&
        relativeWithin(grant.resolvedDirectory, action.cwd),
    );
  }

  createTurnExecutor(input: Parameters<typeof createCommandTurnExecutor>[1]): CommandToolExecutor {
    return createCommandTurnExecutor(
      {
        workspaceRoot: this.#workspaceRoot,
        originalsDirectory: this.#originalsDirectory,
        grants: this.#grants,
        revoked: this.#revoked,
        active: this.#active,
        originalClaims: this.#originalClaims,
        limits: this.#limits,
        reviewBackends: this.#reviewBackends,
        registry: this.#registry,
        redact: this.#redact,
      },
      input,
    );
  }
}
