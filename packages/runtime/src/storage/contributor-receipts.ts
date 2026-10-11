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
  parseContributors,
  type ContributorObservation,
  type ContributorReadback,
  type RequestContributor,
} from "../usage/contributors.ts";

const RECEIPT_BYTES = 1024 * 1024;
export interface ContributorReceiptStore {
  record(observation: ContributorObservation): void;
  read(
    observation: Omit<ContributorObservation, "contributors">,
  ):
    | { readonly status: "available"; readonly contributors: readonly RequestContributor[] }
    | { readonly status: "unknown" | "unavailable" };
}
function sameScope(
  left: ContributorObservation["scope"],
  right: ContributorObservation["scope"],
): boolean {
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
function validBinding(value: Omit<ContributorObservation, "contributors">): boolean {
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
    typeof value.intentSequence === "string" &&
    /^(?:0|[1-9]\d{0,127})$/u.test(value.intentSequence)
  );
}
function boundContributors(
  contributors: readonly RequestContributor[],
  scope: ContributorObservation["scope"],
): boolean {
  return contributors.every(
    (entry) =>
      !entry.sourceId.startsWith("conversation-v1:") ||
      (scope.clientId === "private-user" &&
        scope.identity.historyId === "private-history-v1" &&
        entry.sourceId.split(":")[1] === scope.identity.sessionId),
  );
}
function parseReceipt(
  value: unknown,
  expected: Omit<ContributorObservation, "contributors">,
): readonly RequestContributor[] | undefined {
  if (
    !object(value) ||
    Object.keys(value).length !== 6 ||
    value["kind"] !== "request-contributors" ||
    (value["schemaVersion"] !== 1 && value["schemaVersion"] !== 2) ||
    value["effectId"] !== expected.effectId ||
    value["intentSequence"] !== expected.intentSequence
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
  if (!sameScope(scope as unknown as ContributorObservation["scope"], expected.scope))
    return undefined;
  const contributors = parseContributors(value["contributors"], value["schemaVersion"] as 1 | 2);
  return contributors && boundContributors(contributors, expected.scope) ? contributors : undefined;
}
export function openContributorReceiptStore(options: {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
}): ContributorReceiptStore {
  const directory = openPrivateSubdirectory(
    options.stateDirectory,
    options.workspaceDirectory,
    "contributor-receipts",
  );
  const conflicts = new Set<string>();
  const pathFor = (observation: Omit<ContributorObservation, "contributors">) =>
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
    record(observation: ContributorObservation): void {
      const contributors = parseContributors(observation.contributors);
      if (
        !contributors ||
        !validBinding(observation) ||
        !boundContributors(contributors, observation.scope)
      )
        throw new TypeError("invalid request contributor observation");
      const path = pathFor(observation);
      withPrivateFileLock(path, () => {
        const existing = readPrivateJson(path, RECEIPT_BYTES);
        if (existing !== undefined) {
          const previous = parseReceipt(existing, observation);
          if (!previous || JSON.stringify(previous) !== JSON.stringify(contributors)) {
            conflicts.add(path);
            throw new Error("request contributor receipt conflict");
          }
          return;
        }
        writePrivateJsonAtomic(
          path,
          {
            kind: "request-contributors",
            schemaVersion: contributors.some((entry) => entry.sourceId !== "unknown") ? 2 : 1,
            scope: observation.scope,
            effectId: observation.effectId,
            intentSequence: observation.intentSequence,
            contributors,
          },
          RECEIPT_BYTES,
        );
      });
    },
    read(observation: Omit<ContributorObservation, "contributors">) {
      try {
        if (!validBinding(observation) || conflicts.has(pathFor(observation)))
          return { status: "unavailable" as const };
        const value = readPrivateJson(pathFor(observation), RECEIPT_BYTES);
        if (value === undefined) return { status: "unknown" as const };
        const contributors = parseReceipt(value, observation);
        return contributors
          ? { status: "available" as const, contributors }
          : { status: "unavailable" as const };
      } catch {
        return { status: "unavailable" as const };
      }
    },
  });
}
export function readSubmissionContributors(input: {
  readonly scope: ContributorObservation["scope"];
  readonly profileId: string;
  readonly submission: JournalSubmission | undefined;
  readonly store: ContributorReceiptStore | undefined;
  readonly classify: (effectId: string) => unknown;
}): ContributorReadback {
  const base = {
    identity: input.scope.identity,
    profileId: input.profileId,
    submissionId: input.scope.submissionId,
  };
  if (input.submission && !sameScope(input.submission.scope, input.scope))
    return { ...base, status: "unavailable", requests: [] };
  const effects = (input.submission?.effects ?? []).filter(
    (effect) => input.classify(effect.effectId) !== undefined,
  );
  if (effects.length > 256) return { ...base, status: "unavailable", requests: [] };
  const requests = effects.map((effect) => {
    const read = input.store?.read({
      scope: input.scope,
      effectId: effect.effectId,
      intentSequence: effect.intentSequence,
    }) ?? { status: "unavailable" as const };
    return Object.freeze({
      effectId: effect.effectId,
      intentSequence: effect.intentSequence,
      status: read.status,
      contributors: read.status === "available" ? read.contributors : [],
    });
  });
  const status = requests.some((request) => request.status === "unavailable")
    ? "unavailable"
    : requests.length === 0 || requests.some((request) => request.status === "unknown")
      ? "unknown"
      : "available";
  return Object.freeze({ ...base, status, requests: Object.freeze(requests) });
}
