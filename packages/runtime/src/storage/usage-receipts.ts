import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "./private-files.ts";
import type { JournalSubmission } from "./journal.ts";
import {
  REVIEWER_USAGE_PREFIX,
  matchesReviewerAttempt,
  reviewerProvider,
  type ReviewerAttempt,
} from "../usage/reviewer.ts";
import {
  hasReportedCounts,
  parseReportedUsage,
  reportedUsage,
  type UsageObservation,
  type UsageProvider,
  type UsageReadback,
  type UsageReadbackCall,
} from "../usage/reported.ts";

const RECEIPT_BYTES = 16 * 1024;
export interface UsageReceiptStore {
  recordReviewer?(attempt: ReviewerAttempt): void;
  readReviewer?(
    scope: UsageObservation["scope"],
    effect: NonNullable<JournalSubmission>["effects"][number],
  ):
    | { readonly status: "present"; readonly attempt: ReviewerAttempt }
    | { readonly status: "unknown" | "unavailable" };
  record(observation: UsageObservation): void;
  read(
    observation: UsageObservation,
  ):
    | { readonly status: "present"; readonly call: UsageObservation["call"] }
    | { readonly status: "unknown" | "unavailable" };
}
function sameScope(left: UsageObservation["scope"], right: UsageObservation["scope"]): boolean {
  return (
    left.clientId === right.clientId &&
    left.submissionId === right.submissionId &&
    left.identity.runtimeId === right.identity.runtimeId &&
    left.identity.historyId === right.identity.historyId &&
    left.identity.sessionId === right.identity.sessionId
  );
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function identifier(candidate: unknown): boolean {
  return (
    typeof candidate === "string" &&
    candidate.length > 0 &&
    candidate.length <= 256 &&
    !candidate.includes("\0")
  );
}
function validObservation(value: UsageObservation): boolean {
  return (
    object(value.scope) &&
    Object.keys(value.scope).length === 3 &&
    object(value.scope.identity) &&
    Object.keys(value.scope.identity).length === 3 &&
    [
      value.scope.identity.runtimeId,
      value.scope.identity.historyId,
      value.scope.identity.sessionId,
      value.scope.clientId,
      value.scope.submissionId,
      value.effectId,
    ].every(identifier) &&
    typeof value.resultSequence === "string" &&
    /^(?:0|[1-9]\d{0,127})$/u.test(value.resultSequence) &&
    parseReportedUsage(value.call) !== undefined
  );
}
// A repeated record of one result may carry a later clock reading; the usage itself must match.
function withoutFinish(call: UsageObservation["call"]): Record<string, unknown> {
  const { finishedAtMs: _finished, startedAtMs: _started, firstTokenAtMs: _first, ...rest } = call;
  return rest;
}
function equalCalls(left: UsageObservation["call"], right: UsageObservation["call"]): boolean {
  const a = withoutFinish(left);
  const b = withoutFinish(right);
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, value]) => b[key] === value)
  );
}
function parseReceipt(
  value: unknown,
  expected: UsageObservation,
): UsageObservation["call"] | undefined {
  if (
    !object(value) ||
    Object.keys(value).length !== 6 ||
    value["kind"] !== "provider-usage" ||
    value["schemaVersion"] !== 1 ||
    value["effectId"] !== expected.effectId ||
    value["resultSequence"] !== expected.resultSequence
  )
    return undefined;
  const scope = value["scope"];
  if (
    !object(scope) ||
    Object.keys(scope).length !== 3 ||
    !object(scope["identity"]) ||
    Object.keys(scope["identity"]).length !== 3
  )
    return undefined;
  if (!sameScope(scope as unknown as UsageObservation["scope"], expected.scope)) return undefined;
  const call = parseReportedUsage(value["call"]);
  return call && call.provider === expected.call.provider && call.request === expected.call.request
    ? call
    : undefined;
}
export function openUsageReceiptStore(options: {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
}): UsageReceiptStore {
  const directory = openPrivateSubdirectory(
    options.stateDirectory,
    options.workspaceDirectory,
    "usage-receipts",
  );
  const conflicts = new Set<string>();
  const pathFor = (observation: UsageObservation) =>
    join(
      directory,
      createHash("sha256")
        .update(
          JSON.stringify([
            observation.scope.identity.runtimeId,
            observation.scope.identity.historyId,
            observation.scope.identity.sessionId,
            observation.scope.clientId,
            observation.scope.submissionId,
            observation.effectId,
          ]),
        )
        .digest("hex") + ".json",
    );
  return Object.freeze({
    recordReviewer(attempt: ReviewerAttempt): void {
      if (!validReviewer({ ...attempt })) throw new TypeError("invalid reviewer usage metadata");
      const path =
        pathFor({ ...attempt, resultSequence: "0", call: reportedUsage(attempt.provider, 1, {}) }) +
        ".reviewer.json";
      withPrivateFileLock(path, () => {
        const value = { kind: "reviewer-attempt", schemaVersion: 1, ...attempt };
        const existing = readPrivateJson(path, RECEIPT_BYTES);
        if (existing !== undefined) {
          if (
            !object(existing) ||
            existing["kind"] !== "reviewer-attempt" ||
            existing["schemaVersion"] !== 1 ||
            Object.keys(existing).length !== 11 ||
            !equalReviewerMetadata(existing, attempt)
          ) {
            // Persist the conflict so reopening cannot rehabilitate disputed attribution.
            writePrivateJsonAtomic(
              path + ".conflict.json",
              { kind: "reviewer-attempt-conflict", schemaVersion: 1 },
              RECEIPT_BYTES,
            );
            throw new Error("reviewer usage metadata conflict");
          }
          return;
        }
        writePrivateJsonAtomic(path, value, RECEIPT_BYTES);
      });
    },
    readReviewer(
      scope: UsageObservation["scope"],
      effect: NonNullable<JournalSubmission>["effects"][number],
    ) {
      try {
        const path =
          pathFor({
            scope,
            effectId: effect.effectId,
            resultSequence: "0",
            call: reportedUsage("responses", 1, {}),
          }) + ".reviewer.json";
        if (readPrivateJson(path + ".conflict.json", RECEIPT_BYTES) !== undefined)
          return { status: "unavailable" as const };
        const value = readPrivateJson(path, RECEIPT_BYTES);
        if (value === undefined) return { status: "unknown" as const };
        if (
          !object(value) ||
          value["kind"] !== "reviewer-attempt" ||
          value["schemaVersion"] !== 1 ||
          Object.keys(value).length !== 11
        )
          return { status: "unavailable" as const };
        const { kind: _kind, schemaVersion: _version, ...candidate } = value;
        if (!validReviewer(candidate)) return { status: "unavailable" as const };
        return matchesReviewerAttempt(candidate, scope, effect)
          ? { status: "present" as const, attempt: candidate }
          : { status: "unavailable" as const };
      } catch {
        return { status: "unavailable" as const };
      }
    },
    record(observation: UsageObservation): void {
      const call = parseReportedUsage(observation.call);
      if (!call || !validObservation(observation))
        throw new TypeError("invalid provider usage observation");
      const path = pathFor(observation);
      withPrivateFileLock(path, () => {
        const existing = readPrivateJson(path, RECEIPT_BYTES);
        if (existing !== undefined) {
          const previous = parseReceipt(existing, observation);
          if (!previous || !equalCalls(previous, call)) {
            conflicts.add(path);
            if (observation.effectId.startsWith(REVIEWER_USAGE_PREFIX))
              writePrivateJsonAtomic(
                path + ".reviewer.json.conflict.json",
                { kind: "reviewer-attempt-conflict", schemaVersion: 1 },
                RECEIPT_BYTES,
              );
            throw new Error("provider usage receipt conflict");
          }
          return;
        }
        writePrivateJsonAtomic(
          path,
          {
            kind: "provider-usage",
            schemaVersion: 1,
            scope: observation.scope,
            effectId: observation.effectId,
            resultSequence: observation.resultSequence,
            call,
          },
          RECEIPT_BYTES,
        );
      });
    },
    read(observation: UsageObservation) {
      try {
        if (!validObservation(observation) || conflicts.has(pathFor(observation)))
          return { status: "unavailable" as const };
        const value = readPrivateJson(pathFor(observation), RECEIPT_BYTES);
        if (value === undefined) return { status: "unknown" as const };
        const call = parseReceipt(value, observation);
        return call ? { status: "present" as const, call } : { status: "unavailable" as const };
      } catch {
        return { status: "unavailable" as const };
      }
    },
  });
}
export function readSubmissionUsage(input: {
  readonly scope: UsageObservation["scope"];
  readonly profileId: string;
  readonly submission: JournalSubmission | undefined;
  readonly store: UsageReceiptStore | undefined;
  readonly classify: (
    effectId: string,
  ) => { readonly provider: UsageProvider; readonly request: number } | undefined;
}): UsageReadback {
  const base = {
    identity: input.scope.identity,
    profileId: input.profileId,
    submissionId: input.scope.submissionId,
  };
  if (input.submission && !sameScope(input.submission.scope, input.scope))
    return { ...base, status: "unavailable", calls: [] };
  const effects = (input.submission?.effects ?? []).flatMap((effect) => {
    const classification = classifyReviewer(effect.effectId) ?? input.classify(effect.effectId);
    return classification ? [{ effect, classification }] : [];
  });
  if (effects.length > 256) return { ...base, status: "unavailable", calls: [] };
  const calls: UsageReadbackCall[] = effects.map(({ effect, classification }) => {
    const reviewer = effect.effectId.startsWith(REVIEWER_USAGE_PREFIX)
      ? (input.store?.readReviewer?.(input.scope, effect) ?? { status: "unavailable" as const })
      : undefined;
    const unknown = reportedUsage(classification.provider, classification.request, {});
    const observation = {
      scope: input.scope,
      effectId: effect.effectId,
      resultSequence: effect.resultSequence ?? "0",
      call: unknown,
    };
    const read =
      reviewer && reviewer.status !== "present"
        ? { status: reviewer.status }
        : effect.resultSequence === null
          ? { status: "unknown" as const }
          : (input.store?.read(observation) ?? { status: "unavailable" as const });
    const usageStatus =
      read.status === "present"
        ? hasReportedCounts(read.call)
          ? "available"
          : "unknown"
        : read.status;
    return Object.freeze({
      effectId: effect.effectId,
      resultSequence: effect.resultSequence,
      outcome: effect.outcome,
      usageStatus,
      call: read.status === "present" ? read.call : unknown,
      ...(reviewer === undefined
        ? {}
        : {
            purpose: "command-review" as const,
            reviewer:
              reviewer.status === "present"
                ? {
                    providerReference: reviewer.attempt.providerReference,
                    modelReference: reviewer.attempt.modelReference,
                  }
                : null,
          }),
    });
  });
  const status = calls.some((call) => call.usageStatus === "unavailable")
    ? "unavailable"
    : calls.length === 0 || calls.some((call) => call.usageStatus === "unknown")
      ? "unknown"
      : "available";
  return Object.freeze({ ...base, status, calls: Object.freeze(calls) });
}

function classifyReviewer(
  effectId: string,
): { provider: UsageProvider; request: number } | undefined {
  if (!effectId.startsWith(REVIEWER_USAGE_PREFIX)) return undefined;
  for (const provider of ["messages", "responses", "generate-content"] as const) {
    if (effectId.startsWith(`${REVIEWER_USAGE_PREFIX}${provider}_`))
      return { provider, request: 1 };
  }
  return undefined;
}
function validReviewer(
  value: Record<string, unknown>,
): value is Record<string, unknown> & ReviewerAttempt {
  if (Object.keys(value).length !== 9 || !object(value["execution"]) || !object(value["scope"]))
    return false;
  const provider = reviewerProvider(String(value["providerReference"]));
  if (provider === undefined || provider !== value["provider"]) return false;
  const execution = value["execution"];
  const scope = value["scope"];
  return (
    Object.keys(execution).length === 4 &&
    [
      execution["profileId"],
      execution["runId"],
      execution["generation"],
      execution["configRevision"],
    ].every(identifier) &&
    [value["effectId"], value["callId"], value["providerReference"], value["modelReference"]].every(
      identifier,
    ) &&
    typeof value["intentSequence"] === "string" &&
    /^(?:0|[1-9]\d{0,127})$/u.test(value["intentSequence"]) &&
    typeof value["operationDigest"] === "string" &&
    /^[a-f0-9]{64}$/u.test(value["operationDigest"]) &&
    typeof value["effectId"] === "string" &&
    classifyReviewer(value["effectId"])?.provider === value["provider"] &&
    object(scope["identity"]) &&
    Object.keys(scope).length === 3 &&
    Object.keys(scope["identity"]).length === 3 &&
    [scope["clientId"], scope["submissionId"], ...Object.values(scope["identity"])].every(
      identifier,
    )
  );
}

function equalReviewerMetadata(value: Record<string, unknown>, attempt: ReviewerAttempt): boolean {
  const { kind: _kind, schemaVersion: _version, ...previous } = value;
  if (!validReviewer(previous)) return false;
  return (
    previous.effectId === attempt.effectId &&
    previous.intentSequence === attempt.intentSequence &&
    previous.operationDigest === attempt.operationDigest &&
    previous.callId === attempt.callId &&
    previous.provider === attempt.provider &&
    previous.providerReference === attempt.providerReference &&
    previous.modelReference === attempt.modelReference &&
    sameScope(previous.scope, attempt.scope) &&
    previous.execution.profileId === attempt.execution.profileId &&
    previous.execution.runId === attempt.execution.runId &&
    previous.execution.generation === attempt.execution.generation &&
    previous.execution.configRevision === attempt.execution.configRevision
  );
}
