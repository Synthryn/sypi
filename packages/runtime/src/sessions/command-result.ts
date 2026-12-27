import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { networkPath } from "../commands/command-platform.ts";
import { resolveProgram } from "../commands/compound-command.ts";
import {
  actionWithinLimit,
  type CommandAction,
  type CommandDecisionReceipt,
  type CommandReviewContext,
} from "../commands/command-approval.ts";
import { approvalDisplayAction } from "../commands/command-review.ts";
import { capturedStreams } from "./command-stream.ts";
import type { OwnedCommandResult } from "../commands/process-runner.ts";
import type { CommandToolCall, CommandToolResult } from "../agent/file-tool-prepare.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import type { AdmittedSubmission, Authorization, CapturedGrant } from "./command-execution.ts";
import {
  canonicalExecutable,
  checkedRelativePath,
  passedCommandEnvironment,
  relativeWithin,
} from "./command-policy.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

const MAX_USER_OUTPUT_BYTES = 256;
export function copyExecution(
  value: AdmittedSubmission["execution"],
): AdmittedSubmission["execution"] {
  return Object.freeze({ ...value });
}

export function sameExecution(left: AdmittedSubmission["execution"], right: unknown): boolean {
  return (
    isRecord(right) &&
    left.profileId === right["profileId"] &&
    left.runId === right["runId"] &&
    left.generation === right["generation"] &&
    left.configRevision === right["configRevision"]
  );
}

export function sameAction(left: CommandAction, right: CommandAction): boolean {
  return (
    left.executable === right.executable &&
    left.cwd === right.cwd &&
    JSON.stringify(left.argv) === JSON.stringify(right.argv) &&
    JSON.stringify(left.environment) === JSON.stringify(right.environment)
  );
}

/** Why a call cannot run as given; `detail` tells the model how to correct it. */
export type CallAction =
  | { readonly status: "ready"; readonly action: CommandAction }
  | { readonly status: "refused"; readonly detail?: string };

const REFUSED: CallAction = Object.freeze({ status: "refused" });

export function actionForCall(call: CommandToolCall, workspaceRoot: string): CallAction {
  try {
    if (call.executable.includes("\0")) return REFUSED;
    // Before anything looks at the disk: looking is already contact with the other machine.
    if ([call.executable, call.cwd].some(networkPath))
      return {
        status: "refused",
        detail:
          "Network (UNC) and device paths are refused; use a program and folder on this machine.",
      };
    // A bare program name is found the way a shell would, on the PATH the command will run with.
    const named = isAbsolute(call.executable)
      ? call.executable
      : call.executable.includes("/")
        ? undefined
        : resolveProgram(
            call.executable,
            { ...passedCommandEnvironment(workspaceRoot), ...call.environment },
            workspaceRoot,
          );
    if (named === undefined)
      return {
        status: "refused",
        detail: call.executable.includes("/")
          ? "Give a program name or an absolute path, not a relative path."
          : `The program "${call.executable.slice(0, 200)}" was not found on PATH (directories inside the workspace are not searched). Give its absolute path.`,
      };
    const executable = canonicalExecutable(named);
    if (typeof executable !== "string")
      return { status: "refused", detail: `The executable ${executable.why}.` };
    const cwd = commandCwd(call.cwd, workspaceRoot);
    if (typeof cwd !== "string") return cwd;
    const ready = {
      status: "ready" as const,
      action: Object.freeze({
        executable,
        argv: Object.freeze([...call.argv]),
        cwd,
        environment: Object.freeze(
          Object.assign(
            Object.create(null),
            call.environment,
            Object.fromEntries(
              Object.keys(call.secretEnvironment ?? {}).map((n) => [n, "[stored]"]),
            ),
          ),
        ),
      }),
    };
    // Refused here so that the safety rules never parse an action too long to run.
    return actionWithinLimit(ready.action)
      ? ready
      : {
          status: "refused",
          detail: "The command is longer than 32 KB; put the long part in a file.",
        };
  } catch {
    return REFUSED;
  }
}

/**
 * Models often send the workspace's absolute path although the tool asks for a relative one, so an
 * absolute directory is accepted when it resolves inside the (already canonical) workspace root.
 */
function commandCwd(requested: string, workspaceRoot: string): string | CallAction {
  const fix = 'use a workspace-relative directory such as "."';
  const refused = (why: string): CallAction => ({
    status: "refused",
    detail: `The working directory ${requested} ${why}; ${fix}.`,
  });
  let cwd: string;
  try {
    cwd = realPath(
      isAbsolute(requested)
        ? requested
        : resolve(workspaceRoot, checkedRelativePath(requested, "command working directory")),
    );
  } catch (error) {
    return refused(error instanceof TypeError ? "is outside the workspace" : "does not exist");
  }
  if (!relativeWithin(workspaceRoot, cwd)) return refused("is outside the workspace");
  if (!statSync(cwd).isDirectory()) return refused("is not a directory");
  return cwd;
}

export function decisionForTool(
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

export function safeRationale(value: string, workspaceRoot: string): string {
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

export function safeOutput(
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

export function makeReviewContext(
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

export function commandOperation(input: {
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

export function originalResult(value: unknown): CommandToolResult | undefined {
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
    (value["note"] !== undefined && typeof value["note"] !== "string") ||
    (value["status"] === "completed" &&
      value["note"] === undefined &&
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

/** How a command ended, when that was not a plain exit; `undefined` when nobody knows how it ended. */
function endNote(output: OwnedCommandResult, limitMs: number): string | null | undefined {
  // Without an exit code or a signal the process was never seen to end.
  if (output.exitCode === null && output.signal === null) return undefined;
  const left =
    output.cleanup.status === "complete" ? "" : " Processes it started may still be running.";
  const stopped = output.status === "incomplete" ? output.cause : output.status;
  if (stopped === "timed_out")
    return `${output.reason ?? `stopped after ${limitMs / 1000} s at its time limit`}.${left}`;
  // A cancelled or revoked command stays unknown: it was stopped in the middle of its work.
  if (stopped !== "exited") return undefined;
  if (output.signal !== null) return `ended by signal ${output.signal}.${left}`;
  return left === "" ? null : left.trim();
}

export async function runResultValue(
  output: OwnedCommandResult,
  decision: CommandDecisionReceipt,
  limitMs: number,
  redact: ((text: string) => string) | undefined,
) {
  const note = endNote(output, limitMs);
  if (note === undefined || output.cleanup.status === "not_started") return undefined;
  const { captured, full } = await capturedStreams(output, redact);
  const result: Extract<CommandToolResult, { status: "completed" }> = Object.freeze({
    status: "completed",
    operation: "command",
    exitCode: output.exitCode,
    signal: output.signal,
    ...captured,
    ...(note === null ? {} : { note }),
    cleanup: output.cleanup,
    decision: decisionForTool(decision),
  });
  return { result, full };
}

export function operationFor(
  callId: string,
  currentExecution: AdmittedSubmission["execution"],
  authorization: Authorization,
) {
  return commandOperation({
    callId,
    execution: currentExecution,
    grant: authorization.grant,
    action: authorization.action,
  });
}
