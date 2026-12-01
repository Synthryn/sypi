import { unlink } from "node:fs/promises";
import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { type Journal, type JournalScope } from "../../storage/journal.ts";
import {
  type ManagedFileExecution,
  type ManagedFileResourceIdentity,
  type ManagedFileToolResult,
} from "./types.ts";

export function operationIdentity(input: {
  readonly root: string;
  readonly resource: { readonly path: string; readonly relativePath: string };
  readonly identity: ManagedFileResourceIdentity;
  readonly execution: ManagedFileExecution;
  readonly scope: JournalScope;
  readonly grantId: string;
}): ControlObject {
  return {
    workspaceRoot: input.root,
    resourcePath: input.resource.path,
    path: input.resource.relativePath,
    resourceDevice: input.identity.device,
    resourceInode: input.identity.inode,
    profileId: input.execution.profileId,
    runId: input.execution.runId,
    generation: input.execution.generation,
    configRevision: input.execution.configRevision,
    journalRuntimeId: input.scope.identity.runtimeId,
    journalHistoryId: input.scope.identity.historyId,
    journalSessionId: input.scope.identity.sessionId,
    journalClientId: input.scope.clientId,
    journalSubmissionId: input.scope.submissionId,
    grantId: input.grantId,
  };
}

export function priorEffect(
  result: Awaited<ReturnType<Journal["recordIntent"]>>,
): ManagedFileToolResult | undefined {
  if (result.created) return undefined;
  const effect = result.effect;
  if (!effect) return { status: "reconcile", reason: "prior-effect" };
  return {
    status: "reconcile",
    reason: effect.recovery === "outcome-unknown" ? "outcome-unknown" : "prior-effect",
    recovery: effect.recovery,
  };
}

export function controlObject(value: unknown): ControlObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ControlObject)
    : undefined;
}

export async function cleanup(path: string | undefined): Promise<void> {
  if (path) await unlink(path).catch(() => undefined);
}

export async function inputJournalIntent(
  journal: Journal,
  scope: JournalScope,
  callId: string,
  operation: ControlValue,
): ReturnType<Journal["recordIntent"]> {
  return journal.recordIntent(scope, callId, operation);
}

export async function finish(
  journal: Journal,
  scope: JournalScope,
  callId: string,
  outcome: "completed" | "failed" | "cancelled",
): Promise<boolean> {
  try {
    await journal.recordResult(scope, callId, outcome);
    return true;
  } catch {
    return false;
  }
}

export async function cancelIntent(
  journal: Journal,
  scope: JournalScope,
  callId: string,
): Promise<ManagedFileToolResult | undefined> {
  return (await finish(journal, scope, callId, "cancelled"))
    ? undefined
    : { status: "reconcile", reason: "result-unavailable" };
}
