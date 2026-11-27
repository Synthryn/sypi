import {
  commandConsentSelectors,
  type GrantClaim,
  type GrantEnforcement,
} from "../service/grants.ts";
import { accessSync, constants as fsConstants, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import {
  createCommandApprovalBoundary,
  type CommandAction,
  type CommandApprovalMode,
  type CommandDecisionReceipt,
  type CommandReviewBackends,
  type CommandReviewContext,
  type CommandReviewCriteria,
  type CommandReviewerSelection,
  type CommandUserApprovalRequest,
  type CommandAuthorizationSnapshot,
  type TrustedCommandApprovalSettings,
} from "../commands/command-approval.ts";
import {
  approvalDisplayAction,
  normalizeCommandReviewCriteria,
  normalizeCommandReviewerSelection,
  sanitizeCommandOutput,
} from "../commands/command-review.ts";
import {
  runOwnedCommand,
  startOwnedSession,
  type OwnedSession,
  type OwnedCommandInput,
  type OwnedCommandResult,
} from "../commands/process-runner.ts";
import type { JobManager } from "../commands/jobs.ts";
import { todoSessionKey } from "../tools/todo.ts";
import {
  createOriginalStore,
  isExpiredOriginal,
  commandOutputPrefix,
} from "../artifacts/originals.ts";
import type {
  CommandToolCall,
  CommandToolExecutor,
  CommandToolResult,
} from "../agent/file-turn-core.ts";
import type { ClientSubmitResult } from "./client-submit.ts";
import {
  matchesJournalOperation,
  type JournalEffect,
  type OpenJournal,
} from "../storage/journal.ts";
import type { ActivityEvent, EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { createReviewerAccounting } from "../usage/reviewer.ts";
import type { UsageReceiptStore } from "../storage/usage-receipts.ts";

export type { CommandApprovalMode } from "../commands/command-approval.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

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
}

export interface RuntimeCommandGrantSummary {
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

interface CapturedGrant extends RuntimeCommandGrant {
  readonly executable: string;
  readonly directory: string;
  readonly requireUserApproval: boolean;
  readonly resolvedDirectory: string;
}

interface NormalizedLimits {
  readonly deadlineMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
  readonly cleanupBudgetMs: number;
  readonly terminationGraceMs: number;
}

interface Authorization {
  readonly grant: CapturedGrant;
  readonly userApprovalRequired: boolean;
  readonly action: CommandAction;
}

type AuthorizationResult =
  | { readonly status: "denied"; readonly reason: "policy" | "revoked" | "hard-policy" }
  | { readonly status: "allowed"; readonly authorization: Authorization };

interface ExecutionOutcome {
  readonly kind: "command-result";
  readonly value: CommandToolResult;
}

const DEFAULT_LIMITS: NormalizedLimits = Object.freeze({
  deadlineMs: 30_000,
  maxStdoutBytes: 32 * 1024,
  maxStderrBytes: 32 * 1024,
  cleanupBudgetMs: 1_000,
  terminationGraceMs: 150,
});
const MAX_COMMAND_GRANTS = 128;
const MAX_USER_OUTPUT_BYTES = 256;
const PRIVILEGE_ELEVATION_EXECUTABLES = new Set(["sudo", "su", "doas", "pkexec"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function exactDataKeys(
  value: object,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Reflect.ownKeys(value);
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.length === required.length + optional.filter((key) => Object.hasOwn(value, key)).length &&
    keys.every((key) => typeof key === "string" && allowed.has(key)) &&
    keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return (
        descriptor !== undefined && descriptor.enumerable && Object.hasOwn(descriptor, "value")
      );
    })
  );
}

function text(value: unknown, label: string, maxBytes = 256): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    Buffer.byteLength(value, "utf8") > maxBytes
  ) {
    throw new TypeError(`${label} is invalid`);
  }
  return value;
}

function relativeWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function checkedRelativePath(value: unknown, label: string): string {
  const path = text(value, label, 8 * 1024);
  if (isAbsolute(path) || path.includes("\\") || path.split("/").some((part) => part === "..")) {
    throw new TypeError(`${label} must remain inside the selected workspace`);
  }
  return path;
}

function captureLimits(value: unknown): NormalizedLimits {
  if (value === undefined) return DEFAULT_LIMITS;
  if (
    !isPlainRecord(value) ||
    !exactDataKeys(
      value,
      [],
      ["deadlineMs", "maxStdoutBytes", "maxStderrBytes", "cleanupBudgetMs", "terminationGraceMs"],
    )
  ) {
    throw new TypeError("command limits are invalid");
  }
  const limits = {
    deadlineMs: value["deadlineMs"] ?? DEFAULT_LIMITS.deadlineMs,
    maxStdoutBytes: value["maxStdoutBytes"] ?? DEFAULT_LIMITS.maxStdoutBytes,
    maxStderrBytes: value["maxStderrBytes"] ?? DEFAULT_LIMITS.maxStderrBytes,
    cleanupBudgetMs: value["cleanupBudgetMs"] ?? DEFAULT_LIMITS.cleanupBudgetMs,
    terminationGraceMs: value["terminationGraceMs"] ?? DEFAULT_LIMITS.terminationGraceMs,
  };
  if (
    !Number.isSafeInteger(limits.deadlineMs) ||
    (limits.deadlineMs as number) < 1 ||
    (limits.deadlineMs as number) > 5 * 60_000 ||
    !Number.isSafeInteger(limits.maxStdoutBytes) ||
    (limits.maxStdoutBytes as number) < 0 ||
    (limits.maxStdoutBytes as number) > 1024 * 1024 ||
    !Number.isSafeInteger(limits.maxStderrBytes) ||
    (limits.maxStderrBytes as number) < 0 ||
    (limits.maxStderrBytes as number) > 1024 * 1024 ||
    !Number.isSafeInteger(limits.cleanupBudgetMs) ||
    (limits.cleanupBudgetMs as number) < 0 ||
    (limits.cleanupBudgetMs as number) > (limits.deadlineMs as number) ||
    !Number.isSafeInteger(limits.terminationGraceMs) ||
    (limits.terminationGraceMs as number) < 0 ||
    (limits.terminationGraceMs as number) > (limits.cleanupBudgetMs as number)
  ) {
    throw new TypeError("command limits are outside the supported bounds");
  }
  return Object.freeze(limits as NormalizedLimits);
}

function captureGrants(value: unknown, workspaceRoot: string): readonly CapturedGrant[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > MAX_COMMAND_GRANTS) {
    throw new TypeError("command grants must be a bounded list");
  }
  const ids = new Set<string>();
  const exactTargets = new Set<string>();
  const grants = value.map((entry) => {
    if (
      !isPlainRecord(entry) ||
      !exactDataKeys(entry, ["id", "executable", "directory"], ["requireUserApproval"])
    ) {
      throw new TypeError("command grant has unsupported fields");
    }
    const id = text(entry["id"], "command grant id");
    if (ids.has(id)) throw new TypeError("command grant identities must be unique");
    ids.add(id);
    const executable = text(entry["executable"], "command executable", 8 * 1024);
    if (!isAbsolute(executable)) throw new TypeError("command executable must be absolute");
    const resolvedExecutable = realpathSync(executable);
    if (resolvedExecutable !== executable || !statSync(executable).isFile()) {
      throw new TypeError("command executable must be a canonical file path");
    }
    accessSync(executable, fsConstants.X_OK);
    const directory = checkedRelativePath(entry["directory"], "command grant directory");
    const resolvedDirectory = realpathSync(resolve(workspaceRoot, directory));
    if (
      !statSync(resolvedDirectory).isDirectory() ||
      !relativeWithin(workspaceRoot, resolvedDirectory)
    ) {
      throw new TypeError("command grant directory must resolve inside the workspace");
    }
    const targetKey = JSON.stringify([executable, resolvedDirectory]);
    if (exactTargets.has(targetKey)) throw new TypeError("command grant targets must be unique");
    exactTargets.add(targetKey);
    const requireUserApproval = entry["requireUserApproval"] ?? false;
    if (typeof requireUserApproval !== "boolean") {
      throw new TypeError("command grant approval requirement must be boolean");
    }
    return Object.freeze({ id, executable, directory, requireUserApproval, resolvedDirectory });
  });
  return Object.freeze(grants);
}

function captureApprovalOptions(value: unknown): RuntimeCommandApprovalOptions {
  if (value === undefined) return Object.freeze({ mode: "always-ask" });
  if (!isPlainRecord(value) || !exactDataKeys(value, [], ["mode", "reviewer", "criteria"])) {
    throw new TypeError("command approval options are invalid");
  }
  const mode = value["mode"] ?? "always-ask";
  if (mode !== "always-ask" && mode !== "auto-approve" && mode !== "approve-all") {
    throw new TypeError("command approval mode is invalid");
  }
  const reviewer =
    value["reviewer"] === undefined
      ? undefined
      : normalizeCommandReviewerSelection(value["reviewer"]);
  const criteria =
    value["criteria"] === undefined ? undefined : normalizeCommandReviewCriteria(value["criteria"]);
  return Object.freeze({
    mode,
    ...(reviewer === undefined ? {} : { reviewer }),
    ...(criteria === undefined ? {} : { criteria }),
  });
}

function copyExecution(value: AdmittedSubmission["execution"]): AdmittedSubmission["execution"] {
  return Object.freeze({ ...value });
}

function sameExecution(left: AdmittedSubmission["execution"], right: unknown): boolean {
  return (
    isRecord(right) &&
    left.profileId === right["profileId"] &&
    left.runId === right["runId"] &&
    left.generation === right["generation"] &&
    left.configRevision === right["configRevision"]
  );
}

function sameAction(left: CommandAction, right: CommandAction): boolean {
  return (
    left.executable === right.executable &&
    left.cwd === right.cwd &&
    JSON.stringify(left.argv) === JSON.stringify(right.argv) &&
    JSON.stringify(left.environment) === JSON.stringify(right.environment)
  );
}

function actionForCall(call: CommandToolCall, workspaceRoot: string): CommandAction | undefined {
  try {
    if (!isAbsolute(call.executable) || call.executable.includes("\0")) return undefined;
    const executable = realpathSync(call.executable);
    if (executable !== call.executable || !statSync(executable).isFile()) return undefined;
    accessSync(executable, fsConstants.X_OK);
    const relativeCwd = checkedRelativePath(call.cwd, "command working directory");
    const cwd = realpathSync(resolve(workspaceRoot, relativeCwd));
    if (!statSync(cwd).isDirectory() || !relativeWithin(workspaceRoot, cwd)) return undefined;
    return Object.freeze({
      executable,
      argv: Object.freeze([...call.argv]),
      cwd,
      environment: Object.freeze(
        Object.assign(
          Object.create(null),
          call.environment,
          Object.fromEntries(Object.keys(call.secretEnvironment ?? {}).map((n) => [n, "[stored]"])),
        ),
      ),
    });
  } catch {
    return undefined;
  }
}

function decisionForTool(
  receipt: CommandDecisionReceipt,
): Extract<CommandToolResult, { status: "completed" }>["decision"] {
  const review = receipt.review;
  return Object.freeze({
    mode: receipt.mode,
    source: receipt.source,
    binding: receipt.binding,
    actionBinding: receipt.actionBinding,
    contextBinding: receipt.contextBinding,
    policyBinding: receipt.policyBinding,
    ...(review === undefined
      ? {}
      : {
          reviewer: Object.freeze({
            provider: review.providerReference,
            model: review.modelReference,
            decision: review.decision,
          }),
        }),
  });
}

function safeRationale(value: string, workspaceRoot: string): string {
  try {
    const display = approvalDisplayAction({
      executable: "agent-rationale",
      argv: [value],
      cwd: workspaceRoot,
      environment: Object.freeze({}),
    });
    const argumentsList = display["argv"];
    return Array.isArray(argumentsList) && typeof argumentsList[0] === "string"
      ? argumentsList[0]
      : "[unavailable]";
  } catch {
    return "[unavailable]";
  }
}

function safeOutput(
  value: string,
  workspaceRoot: string,
  metadata: {
    readonly redacted: boolean;
    readonly transformed: boolean;
    readonly truncated: boolean;
  },
) {
  let preview = "";
  let bytes = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > MAX_USER_OUTPUT_BYTES) break;
    preview += character;
    bytes += characterBytes;
  }
  const limited = preview.length < value.length;
  try {
    const display = approvalDisplayAction({
      executable: "command-output",
      argv: [preview],
      cwd: workspaceRoot,
      environment: Object.freeze({}),
    });
    const argumentsList = display["argv"];
    const sanitized =
      Array.isArray(argumentsList) && typeof argumentsList[0] === "string"
        ? argumentsList[0]
        : "[unavailable]";
    return Object.freeze({
      text: `${sanitized}${limited ? "…[projection truncated]" : ""}`,
      redacted: metadata.redacted || display["redacted"] === true,
      transformed: metadata.transformed || sanitized !== preview,
      truncated: metadata.truncated || limited || display["truncated"] === true,
    });
  } catch {
    return Object.freeze({
      text: "[output unavailable]",
      redacted: true,
      transformed: true,
      truncated: true,
    });
  }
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
      stdout: safeOutput(result.stdout, input.workspaceRoot, {
        redacted: result.stdoutRedacted,
        transformed: result.stdoutTransformed,
        truncated: result.stdoutTruncated,
      }),
      stderr: safeOutput(result.stderr, input.workspaceRoot, {
        redacted: result.stderrRedacted,
        transformed: result.stderrTransformed,
        truncated: result.stderrTruncated,
      }),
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
      stdout: safeOutput(result.stdout, input.workspaceRoot, {
        redacted: result.stdoutRedacted,
        transformed: result.stdoutTransformed,
        truncated: result.stdoutTruncated,
      }),
      stderr: safeOutput(result.stderr, input.workspaceRoot, {
        redacted: result.stderrRedacted,
        transformed: result.stderrTransformed,
        truncated: result.stderrTruncated,
      }),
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
          stdout: safeOutput(result.partial.stdout, input.workspaceRoot, {
            redacted: result.partial.stdoutRedacted,
            transformed: result.partial.stdoutTransformed,
            truncated: result.partial.stdoutTruncated,
          }),
          stderr: safeOutput(result.partial.stderr, input.workspaceRoot, {
            redacted: result.partial.stderrRedacted,
            transformed: result.partial.stderrTransformed,
            truncated: result.partial.stderrTruncated,
          }),
          cleanup: result.partial.cleanup,
        }),
  });
}

function recordText(value: unknown): string {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? "[unavailable]" : serialized;
  } catch {
    return "[unavailable]";
  }
}

function reviewHistory(value: unknown): CommandReviewContext["priorHistory"] {
  if (!Array.isArray(value)) return Object.freeze([]);
  const entries = value.slice(-12).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const kind = entry["kind"];
    const content = entry["content"];
    const source =
      kind === "user-message"
        ? "user"
        : kind === "assistant-message"
          ? "agent"
          : kind === "tool-result" && isRecord(content) && content["operation"] === "command"
            ? "approval"
            : kind === "tool-result"
              ? "tool"
              : undefined;
    if (!source) return [];
    return [
      Object.freeze({
        source,
        label:
          source === "user"
            ? "Prior user request"
            : source === "agent"
              ? "Prior assistant response"
              : source === "approval"
                ? "Prior command decision and result"
                : "Prior tool result",
        content: recordText(content),
      }),
    ];
  });
  return Object.freeze(entries);
}

function makeReviewContext(
  request: string,
  rationale: string,
  records: unknown,
): CommandReviewContext {
  const priorHistory = reviewHistory(records);
  return Object.freeze({
    userRequest: request,
    taskObjective: request,
    priorHistory,
    localEvidence: Object.freeze([]),
    agentRationale: rationale,
  });
}

function commandOperation(input: {
  readonly callId: string;
  readonly execution: AdmittedSubmission["execution"];
  readonly grant: CapturedGrant;
  readonly action: CommandAction;
}): ControlObject {
  return Object.freeze({
    kind: "direct-command",
    callId: input.callId,
    execution: Object.freeze({ ...input.execution }),
    grantId: input.grant.id,
    action: Object.freeze({
      executable: input.action.executable,
      argv: Object.freeze([...input.action.argv]),
      cwd: input.action.cwd,
      environment: Object.freeze({ ...input.action.environment }),
    }),
  });
}

function originalResult(value: unknown): CommandToolResult | undefined {
  if (
    !isRecord(value) ||
    !["completed", "partial"].includes(String(value["status"])) ||
    value["operation"] !== "command"
  ) {
    return undefined;
  }
  const cleanup = value["cleanup"];
  const decision = value["decision"];
  if (
    (value["exitCode"] !== null &&
      (typeof value["exitCode"] !== "number" || !Number.isSafeInteger(value["exitCode"]))) ||
    (value["signal"] !== null && typeof value["signal"] !== "string") ||
    typeof value["stdout"] !== "string" ||
    typeof value["stderr"] !== "string" ||
    typeof value["stdoutRedacted"] !== "boolean" ||
    typeof value["stderrRedacted"] !== "boolean" ||
    typeof value["stdoutTransformed"] !== "boolean" ||
    typeof value["stderrTransformed"] !== "boolean" ||
    typeof value["stdoutTruncated"] !== "boolean" ||
    typeof value["stderrTruncated"] !== "boolean" ||
    !isRecord(cleanup) ||
    (value["status"] === "completed" &&
      (cleanup["status"] !== "complete" ||
        cleanup["scope"] !== "posix-process-group-only" ||
        cleanup["groupEmpty"] !== true ||
        cleanup["stdioClosed"] !== true ||
        cleanup["detachedDescendants"] !== "not_certified")) ||
    (value["status"] === "partial" && value["captureStatus"] !== "partial") ||
    (cleanup["signalSent"] !== null &&
      cleanup["signalSent"] !== "SIGTERM" &&
      cleanup["signalSent"] !== "SIGKILL") ||
    !isRecord(decision) ||
    (decision["mode"] !== "always-ask" &&
      decision["mode"] !== "auto-approve" &&
      decision["mode"] !== "approve-all") ||
    (decision["source"] !== "mode" &&
      decision["source"] !== "user" &&
      decision["source"] !== "review") ||
    !["binding", "actionBinding", "contextBinding", "policyBinding"].every(
      (key) => typeof decision[key] === "string" && decision[key].length > 0,
    )
  ) {
    return undefined;
  }
  const reviewer = decision["reviewer"];
  if (
    reviewer !== undefined &&
    (!isRecord(reviewer) ||
      typeof reviewer["provider"] !== "string" ||
      typeof reviewer["model"] !== "string" ||
      (reviewer["decision"] !== "allow" && reviewer["decision"] !== "deny"))
  ) {
    return undefined;
  }
  return value as unknown as CommandToolResult;
}

function runResultValue(
  output: OwnedCommandResult,
  decision: CommandDecisionReceipt,
): Extract<CommandToolResult, { status: "completed" }> | undefined {
  if (output.status !== "exited" || output.cleanup.status !== "complete" || output.signal !== null)
    return undefined;
  const stdout = sanitizeCommandOutput(output.stdout.toString("utf8"));
  const stderr = sanitizeCommandOutput(output.stderr.toString("utf8"));
  return Object.freeze({
    status: "completed",
    operation: "command",
    exitCode: output.exitCode,
    signal: output.signal,
    stdout: stdout.text,
    stderr: stderr.text,
    stdoutRedacted: stdout.redacted,
    stderrRedacted: stderr.redacted,
    stdoutTransformed: stdout.transformed,
    stderrTransformed: stderr.transformed,
    stdoutTruncated: output.stdoutTruncated || stdout.truncated,
    stderrTruncated: output.stderrTruncated || stderr.truncated,
    cleanup: output.cleanup,
    decision: decisionForTool(decision),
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

  constructor(input: {
    readonly workspaceRoot: string;
    readonly originalsDirectory: string;
    /** Where running commands are listed so a later runtime can reap them if this one is killed. */
    readonly registry?: string;
    readonly policy?: RuntimeCommandPolicy;
  }) {
    this.#workspaceRoot = realpathSync(input.workspaceRoot);
    this.#originalsDirectory = resolve(input.originalsDirectory);
    this.#registry = input.registry;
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

  createTurnExecutor(input: {
    readonly admitted: RuntimeCommandContext;
    readonly isCurrentOperation?: () => boolean;
    readonly session?: {
      readonly maxPendingStdinBytes: number;
      readonly onStdout: (chunk: Buffer) => void;
      readonly onSession: (session: OwnedSession) => void;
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
  }): CommandToolExecutor {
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
      directory: this.#originalsDirectory,
      scope,
      journal: input.journal,
    });

    const consent = input.grants;
    const authority = admitted.grantAuthority;
    const claims = new Map<string, { claim?: GrantClaim; readonly remembered: boolean }>();
    const secrets = new Map<string, Readonly<Record<string, string>>>();
    const backgroundCalls = new Set<string>();
    const authorize = (call: {
      readonly callId: string;
      readonly execution: AdmittedSubmission["execution"];
      readonly action: CommandAction;
    }): AuthorizationResult => {
      if (!sameExecution(execution, call.execution) || input.isCurrentOperation?.() === false) {
        return { status: "denied", reason: "hard-policy" };
      }
      if (process.platform === "win32") return { status: "denied", reason: "hard-policy" };
      if (PRIVILEGE_ELEVATION_EXECUTABLES.has(basename(call.action.executable).toLowerCase())) {
        return { status: "denied", reason: "hard-policy" };
      }
      if (consent) {
        if (!authority) return { status: "denied", reason: "hard-policy" };
        const state = claims.get(call.callId);
        if (
          !state ||
          (state.claim ? !state.claim.current() : !consent.current(execution.profileId, authority))
        )
          return { status: "denied", reason: "revoked" };
      }
      const matches = this.#grants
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
            directory: relative(this.#workspaceRoot, call.action.cwd) || ".",
            resolvedDirectory: call.action.cwd,
            requireUserApproval: false,
          }
        : legacy;
      if (!grant) return { status: "denied", reason: "policy" };
      if (this.#revoked.has(grant.id)) return { status: "denied", reason: "revoked" };
      return {
        status: "allowed",
        authorization: {
          grant,
          action: call.action,
          userApprovalRequired:
            matches.some((candidate) => candidate.requireUserApproval) ||
            (consent !== undefined && claims.get(call.callId)?.remembered !== true),
        },
      };
    };

    const buildContext = async (
      call: CommandToolCall,
      requestId: string,
    ): Promise<CommandReviewContext | undefined> => {
      try {
        const cut = await input.journal.conversation.readRequestCut(conversationScope, requestId);
        if (!cut) return undefined;
        return makeReviewContext(request, call.why, cut.records);
      } catch {
        return undefined;
      }
    };

    const operationFor = (
      callId: string,
      currentExecution: AdmittedSubmission["execution"],
      authorization: Authorization,
    ) =>
      commandOperation({
        callId,
        execution: currentExecution,
        grant: authorization.grant,
        action: authorization.action,
      });

    const modelResult = (
      result: Extract<CommandToolResult, { status: "completed" }>,
      effectId: string,
    ): CommandToolResult => {
      const stdout = commandOutputPrefix(result.stdout, 8192);
      const stderr = commandOutputPrefix(result.stderr, 8192);
      return {
        ...result,
        stdout,
        stderr,
        stdoutTruncated: result.stdoutTruncated || stdout !== result.stdout,
        stderrTruncated: result.stderrTruncated || stderr !== result.stderr,
        ...(stdout !== result.stdout ||
        stderr !== result.stderr ||
        result.stdoutTruncated ||
        result.stderrTruncated
          ? { original: { submissionId: scope.submissionId, effectId } }
          : {}),
      };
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
      if (this.#revoked.has(authorization.grant.id)) {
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
      if (consent && !claims.get(call.callId)?.claim?.current())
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
          : { status: "reconcile", operation: "command", reason: "result-unavailable" };
      }
      const result = originalResult(stored["result"]);
      return result?.status === "completed"
        ? modelResult(result, call.callId)
        : {
            status: "reconcile",
            operation: "command",
            reason: "result-unavailable",
          };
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
      if (consent && !claims.get(inputCommand.callId)?.claim?.current())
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
      let active = this.#active.get(grantId);
      if (!active) {
        active = new Set();
        this.#active.set(grantId, active);
      }
      active.add(controller);
      const signal =
        inputCommand.signal === undefined
          ? controller.signal
          : AbortSignal.any([inputCommand.signal, controller.signal]);
      let processResult: OwnedCommandResult;
      let streaming: OwnedSession | undefined;
      try {
        // Recheck on the effect owner's turn after the journal await; spawn follows synchronously.
        const atSpawn = authorize(inputCommand);
        if (consent && !claims.get(inputCommand.callId)?.claim?.current()) {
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
        const runnerInput: OwnedCommandInput = {
          executable: atSpawn.authorization.action.executable,
          argv: atSpawn.authorization.action.argv,
          cwd: atSpawn.authorization.action.cwd,
          env: {
            ...atSpawn.authorization.action.environment,
            ...secrets.get(inputCommand.callId),
          },
          signal,
          deadlineMs: this.#limits.deadlineMs,
          maxStdoutBytes: this.#limits.maxStdoutBytes,
          maxStderrBytes: this.#limits.maxStderrBytes,
          cleanupBudgetMs: this.#limits.cleanupBudgetMs,
          terminationGraceMs: this.#limits.terminationGraceMs,
          ...(this.#registry === undefined ? {} : { registry: this.#registry }),
        };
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
            maxPendingStdinBytes: input.session.maxPendingStdinBytes,
            onStdout: input.session.onStdout,
          });
          input.session.onSession(streaming);
          processResult = await streaming.completed;
        } else processResult = await runOwnedCommand(runnerInput);
      } catch {
        await streaming?.stop();
        return {
          kind: "command-result",
          value: { status: "reconcile", operation: "command", reason: "outcome-unknown" },
        };
      } finally {
        active.delete(controller);
        if (active.size === 0) this.#active.delete(grantId);
      }

      const completed = runResultValue(processResult, inputCommand.decision);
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
          if (claim && receipt.effect)
            this.#originalClaims.set(receipt.effect.operationDigest, claim);
        } catch {
          return {
            kind: "command-result",
            value: { status: "reconcile", operation: "command", reason: "result-unavailable" },
          };
        }
        if (
          this.#revoked.has(grantId) ||
          (consent && !claims.get(inputCommand.callId)?.claim?.current())
        ) {
          return {
            kind: "command-result",
            value: { status: "reconcile", operation: "command", reason: "prior-effect" },
          };
        }
        return { kind: "command-result", value: modelResult(completed, inputCommand.callId) };
      }

      if (
        (processResult.status === "spawn_error" || processResult.status === "rejected") &&
        processResult.cleanup.status === "not_started"
      ) {
        const stdout = sanitizeCommandOutput(processResult.stdout.toString("utf8"));
        const stderr = sanitizeCommandOutput(processResult.stderr.toString("utf8"));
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
      const stdout = sanitizeCommandOutput(processResult.stdout.toString("utf8"));
      const stderr = sanitizeCommandOutput(processResult.stderr.toString("utf8"));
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
            stdout: stdout.text,
            stderr: stderr.text,
            stdoutRedacted: stdout.redacted,
            stderrRedacted: stderr.redacted,
            stdoutTransformed: stdout.transformed,
            stderrTransformed: stderr.transformed,
            stdoutTruncated: processResult.stdoutTruncated || stdout.truncated,
            stderrTruncated: processResult.stderrTruncated || stderr.truncated,
            cleanup: processResult.cleanup as unknown as ControlObject,
            decision: decisionForTool(inputCommand.decision) as unknown as ControlObject,
          },
        });
        const claim = claims.get(inputCommand.callId)?.claim;
        if (claim) this.#originalClaims.set(intent.effect.operationDigest, claim);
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
          partial: {
            stdout: stdout.text,
            stderr: stderr.text,
            stdoutRedacted: stdout.redacted,
            stderrRedacted: stderr.redacted,
            stdoutTransformed: stdout.transformed,
            stderrTransformed: stderr.transformed,
            stdoutTruncated: processResult.stdoutTruncated || stdout.truncated,
            stderrTruncated: processResult.stderrTruncated || stderr.truncated,
            cleanup: processResult.cleanup,
          },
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
    }): Promise<ExecutionOutcome> => {
      const { jobs, inputCommand, runnerInput, grantId } = started;
      const revoked = new AbortController();
      const live = this.#active.get(grantId) ?? new Set<AbortController>();
      this.#active.set(grantId, live);
      live.add(revoked);
      const { callId, action, decision } = inputCommand;
      const display = approvalDisplayAction(action);
      const argv = Array.isArray(display["argv"]) ? display["argv"] : [];
      const sessionKey = todoSessionKey(scope.identity);
      const job = jobs.manager.start({
        sessionKey,
        scope: { clientId: scope.clientId, submissionId: scope.submissionId },
        callId,
        label: [basename(action.executable), ...argv.map(String)].join(" ").slice(0, 512),
        sink: jobs.sink(),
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
        onEnd: () => {
          live.delete(revoked);
          if (live.size === 0 && this.#active.get(grantId) === live) this.#active.delete(grantId);
        },
      });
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
        if (claim && receipt.effect)
          this.#originalClaims.set(receipt.effect.operationDigest, claim);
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

    return Object.freeze({
      execute: async ({
        call,
        requestId,
        signal,
      }: Parameters<CommandToolExecutor["execute"]>[0]): Promise<CommandToolResult> => {
        const action = actionForCall(call, this.#workspaceRoot);
        if (!action) return { status: "denied", reason: "policy" };
        if (call.background === true) {
          if (!input.jobs) return { status: "denied", reason: "policy" };
          backgroundCalls.add(call.callId);
        }
        if (consent) {
          if (!authority) return { status: "denied", reason: "policy" };
          const selector = commandConsentSelectors(action, this.#workspaceRoot)[0];
          if (!selector || selector.family !== "command" || selector.mode !== "exact")
            return { status: "denied", reason: "policy" };
          const claim = consent.match(execution.profileId, authority, {
            family: "command",
            executable: selector.executable,
            cwd: selector.cwd.path,
            environmentDigest: selector.environmentDigest,
            argv: action.argv,
          });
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
        const priorResult = await reusePrior(
          call,
          requestId,
          initialAuthorization.authorization,
          operation,
        );
        if (priorResult) return priorResult;

        const rationale = safeRationale(call.why, this.#workspaceRoot);
        const selectedBackends = input.reviewBackends ?? this.#reviewBackends;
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
        const boundary = createCommandApprovalBoundary<ExecutionOutcome>({
          hasPersistentConsent: (current) =>
            claims.get(current.callId)?.remembered === true &&
            claims.get(current.callId)?.claim?.current() === true,
          resolveSettings: (identity) =>
            sameExecution(execution, identity) ? settings : undefined,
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
            const response = await input.requestUserApproval(
              {
                ...approval,
                rationale,
                grantId: initialAuthorization.authorization.grant.id,
              },
              initialAuthorization.authorization.action,
            );
            if (!consent) return response;
            if (
              !isRecord(response) ||
              response["status"] !== "approved" ||
              typeof response["approvalId"] !== "string" ||
              !authority
            )
              return {
                status: "denied",
                binding: approval.bindings.decision,
              };
            const claim = await consent.approved(
              execution.profileId,
              authority,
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
          executeAuthorized: executeEffect,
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
        if (result.status === "executed") return result.result.value;
        if (result.status === "cancelled") {
          return { status: "reconcile", operation: "command", reason: "outcome-unknown" };
        }
        if (result.status === "execution-unknown") {
          return { status: "reconcile", operation: "command", reason: "outcome-unknown" };
        }
        if (result.status !== "denied") {
          return { status: "reconcile", operation: "command", reason: "outcome-unknown" };
        }
        switch (result.reason) {
          case "hard-policy":
            return { status: "denied", reason: "policy" };
          case "authorization-unavailable":
            return { status: "denied", reason: "policy" };
          case "user-denied":
          case "review-denied":
          case "stale-decision":
            return { status: "denied", reason: "policy" };
          case "approval-unavailable":
            return { status: "reconcile", operation: "command", reason: "prior-effect" };
          default:
            return { status: "denied", reason: "policy" };
        }
      },
    });
  }
}

export { captureApprovalOptions as captureRuntimeCommandApprovalOptions };
