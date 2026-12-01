import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { isExpiredOriginal, type OriginalStore } from "../../artifacts/originals.ts";
import {
  JournalConflictError,
  matchesJournalOperation,
  type Journal,
  type JournalEffect,
  type JournalScope,
} from "../../storage/journal.ts";
import { MAX_FILE_READ_BYTES, type FileReadRange } from "../file-read.ts";
import {
  validateFileSearchQuery,
  validateFileSearchRange,
  validateFileSearchResultLimit,
} from "../file-search.ts";
import { validateWorkspaceSearch } from "../workspace-search.ts";
import {
  type ManagedFileExecution,
  type ManagedFileToolResult,
  type ManagedFileUserPolicy,
  type PermissionGrant,
} from "./types.ts";
import { permissionGrants } from "./authority.ts";
import {
  digest,
  executionSnapshot,
  filePath,
  hasOnlyKeys,
  inside,
  nonEmptyText,
  validateManagedFileReadRange,
} from "./identity.ts";
import { controlObject, operationIdentity } from "./intent.ts";

const SEARCH_OPERATION_KEYS = [
  "kind",
  "workspaceRoot",
  "resourcePath",
  "path",
  "resourceDevice",
  "resourceInode",
  "profileId",
  "runId",
  "generation",
  "configRevision",
  "journalRuntimeId",
  "journalHistoryId",
  "journalSessionId",
  "journalClientId",
  "journalSubmissionId",
  "grantId",
  "query",
  "offset",
  "length",
  "maxResults",
] as const;

const SEARCH_RESULT_KEYS = [
  "status",
  "operation",
  "offset",
  "requestedBytes",
  "bytesRead",
  "matches",
  "truncated",
] as const;

function storedSearchResult(
  value: ControlValue | undefined,
  input: {
    readonly root: string;
    readonly resource: { readonly path: string; readonly relativePath: string };
    readonly execution: ManagedFileExecution;
    readonly scope: JournalScope;
    readonly grantId: string;
    readonly query: string;
    readonly range: FileReadRange;
    readonly maxResults: number;
  },
):
  | {
      readonly operation: ControlObject;
      readonly result: Extract<
        ManagedFileToolResult,
        { readonly operation: "search" } | { readonly status: "expired" }
      >;
    }
  | undefined {
  const original = controlObject(value);
  if (!original || !hasOnlyKeys(original, ["operation", "result"])) return undefined;
  const operation = controlObject(original["operation"]);
  if (
    !operation ||
    !hasOnlyKeys(
      operation,
      operation["diagnoseEncoding"] === true
        ? [...SEARCH_OPERATION_KEYS, "diagnoseEncoding"]
        : SEARCH_OPERATION_KEYS,
    ) ||
    operation["kind"] !== "managed-file-search" ||
    operation["resourcePath"] !== input.resource.path ||
    operation["path"] !== input.resource.relativePath ||
    operation["workspaceRoot"] !== input.root ||
    operation["profileId"] !== input.execution.profileId ||
    operation["runId"] !== input.execution.runId ||
    operation["generation"] !== input.execution.generation ||
    operation["configRevision"] !== input.execution.configRevision ||
    operation["journalRuntimeId"] !== input.scope.identity.runtimeId ||
    operation["journalHistoryId"] !== input.scope.identity.historyId ||
    operation["journalSessionId"] !== input.scope.identity.sessionId ||
    operation["journalClientId"] !== input.scope.clientId ||
    operation["journalSubmissionId"] !== input.scope.submissionId ||
    operation["grantId"] !== input.grantId ||
    operation["query"] !== input.query ||
    operation["offset"] !== input.range.offset ||
    operation["length"] !== input.range.length ||
    operation["maxResults"] !== input.maxResults ||
    typeof operation["resourceDevice"] !== "string" ||
    operation["resourceDevice"].length === 0 ||
    typeof operation["resourceInode"] !== "string" ||
    operation["resourceInode"].length === 0
  ) {
    return undefined;
  }
  const stored = controlObject(original["result"]);
  if (isExpiredOriginal(value)) return { operation, result: { status: "expired" } };
  if (
    !stored ||
    !hasOnlyKeys(
      stored,
      stored["diagnostic"] === undefined
        ? SEARCH_RESULT_KEYS
        : [...SEARCH_RESULT_KEYS, "diagnostic"],
    ) ||
    stored["status"] !== "completed" ||
    stored["operation"] !== "search" ||
    stored["offset"] !== input.range.offset ||
    stored["requestedBytes"] !== input.range.length
  ) {
    return undefined;
  }
  const bytesRead = stored["bytesRead"];
  const matches = stored["matches"];
  const truncated = stored["truncated"];
  if (
    typeof bytesRead !== "number" ||
    !Number.isSafeInteger(bytesRead) ||
    bytesRead < 0 ||
    bytesRead > input.range.length ||
    !Array.isArray(matches) ||
    matches.length > input.maxResults ||
    matches.some(
      (match) =>
        typeof match !== "number" ||
        !Number.isSafeInteger(match) ||
        match < input.range.offset ||
        match >= input.range.offset + bytesRead,
    ) ||
    (stored["diagnostic"] !== undefined &&
      (operation["diagnoseEncoding"] !== true ||
        (stored["diagnostic"] !== "nul-byte" && stored["diagnostic"] !== "invalid-utf-8") ||
        matches.length !== 0)) ||
    typeof truncated !== "boolean"
  ) {
    return undefined;
  }
  return {
    operation,
    result: {
      status: "completed",
      operation: "search",
      offset: input.range.offset,
      requestedBytes: input.range.length,
      bytesRead,
      matches: Object.freeze([...matches]) as readonly number[],
      truncated,
      ...(stored["diagnostic"] === "nul-byte" || stored["diagnostic"] === "invalid-utf-8"
        ? { diagnostic: stored["diagnostic"] }
        : {}),
    },
  };
}

function retainedReadGrant(
  input: {
    readonly root: string;
    readonly policy: ManagedFileUserPolicy;
    readonly effect: JournalEffect;
  },
  grantId: string,
  path: string,
): PermissionGrant | undefined {
  const consentId = `consent:${digest(Buffer.from(JSON.stringify(["read", input.effect.effectId, path])))}`;
  return permissionGrants(input.root, input.policy).find(
    (grant) =>
      (grant.id === grantId || grantId === consentId) &&
      grant.operations.has("read") &&
      inside(grant.directory, path),
  );
}

/** Validates retained data against its receipt and the current configured read grant. */
export function retainedSearchOriginal(input: {
  readonly value: ControlValue;
  readonly effect: JournalEffect;
  readonly scope: JournalScope;
  readonly profileId: string;
  readonly root: string;
  readonly policy: ManagedFileUserPolicy;
}): { readonly operation: ControlObject; readonly grantId: string } | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    if (!operation || !matchesJournalOperation(input.effect, operation)) return undefined;
    const grantId = nonEmptyText(operation["grantId"], "permission grant id");
    const resource = filePath(input.root, operation["path"]);
    const grant = retainedReadGrant(input, grantId, resource.path);
    if (!grant) return undefined;
    const execution = executionSnapshot({
      profileId: input.profileId,
      runId: nonEmptyText(operation["runId"], "run id"),
      generation: nonEmptyText(operation["generation"], "generation"),
      configRevision: nonEmptyText(operation["configRevision"], "configuration revision"),
    });
    const query = operation["query"];
    validateFileSearchQuery(query);
    if (typeof query !== "string") return undefined;
    const range = validateFileSearchRange({
      offset: operation["offset"],
      length: operation["length"],
    });
    if (
      range.length >
      (operation["diagnoseEncoding"] === true ? 8 * 1024 * 1024 : MAX_FILE_READ_BYTES)
    )
      return undefined;
    const maxResults = validateFileSearchResultLimit(operation["maxResults"]);
    const stored = storedSearchResult(input.value, {
      root: input.root,
      resource,
      execution,
      scope: input.scope,
      grantId,
      query,
      range,
      maxResults,
    });
    return stored ? { operation: stored.operation, grantId: grant.id } : undefined;
  } catch {
    return undefined;
  }
}

/** Workspace captures are authorized by all their completed file-search receipts. */
export function retainedWorkspaceSearchOriginal(
  input: Parameters<typeof retainedSearchOriginal>[0],
): ControlObject | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    const execution = controlObject(operation?.["execution"]);
    const result = controlObject(original?.["result"]);
    if (
      !operation ||
      operation["kind"] !== "managed-workspace-search" ||
      !matchesJournalOperation(input.effect, operation) ||
      operation["root"] !== input.root ||
      execution?.["profileId"] !== input.profileId
    )
      return undefined;
    const request = operation["request"];
    validateWorkspaceSearch(request);
    if (
      request.callId !== input.effect.effectId ||
      (!isExpiredOriginal(input.value) &&
        (!result || result["status"] !== "completed" || result["operation"] !== "workspace-search"))
    )
      return undefined;
    return operation;
  } catch {
    return undefined;
  }
}

/** Accepts only ordinary captured UTF-8 reads bound to the current session and read grant. */
export function retainedFileReadOriginal(
  input: Parameters<typeof retainedSearchOriginal>[0],
): { readonly operation: ControlObject; readonly grantId: string } | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    const result = controlObject(original?.["result"]);
    if (
      !original ||
      !hasOnlyKeys(original, ["operation", "result"]) ||
      !operation ||
      !result ||
      !matchesJournalOperation(input.effect, operation)
    )
      return undefined;
    const ranged = operation["kind"] === "managed-file-read-range";
    if (!ranged && operation["kind"] !== "managed-file-read") return undefined;
    const keys = SEARCH_OPERATION_KEYS.filter(
      (key) =>
        key !== "query" &&
        key !== "maxResults" &&
        (ranged || (key !== "offset" && key !== "length")),
    );
    if (!hasOnlyKeys(operation, keys)) return undefined;
    const grantId = nonEmptyText(operation["grantId"], "permission grant id");
    const resource = filePath(input.root, operation["path"]);
    const grant = retainedReadGrant(input, grantId, resource.path);
    if (!grant) return undefined;
    const execution = executionSnapshot({
      profileId: input.profileId,
      runId: nonEmptyText(operation["runId"], "run id"),
      generation: nonEmptyText(operation["generation"], "generation"),
      configRevision: nonEmptyText(operation["configRevision"], "configuration revision"),
    });
    const identity = {
      device: nonEmptyText(operation["resourceDevice"], "resource device"),
      inode: nonEmptyText(operation["resourceInode"], "resource inode"),
    };
    const expected = operationIdentity({
      root: input.root,
      resource,
      identity,
      execution,
      scope: input.scope,
      grantId,
    });
    if (Object.entries(expected).some(([key, value]) => operation[key] !== value)) return undefined;
    if (isExpiredOriginal(input.value)) return { operation, grantId: grant.id };
    if (result["status"] !== "completed" || typeof result["text"] !== "string") return undefined;
    const bytes = Buffer.from(result["text"], "utf8");
    if (
      bytes.length > MAX_FILE_READ_BYTES ||
      bytes.includes(0) ||
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) !== result["text"]
    )
      return undefined;
    if (ranged) {
      const range = validateManagedFileReadRange({
        offset: operation["offset"],
        length: operation["length"],
      });
      if (
        !hasOnlyKeys(result, [
          "status",
          "operation",
          "offset",
          "requestedBytes",
          "bytesRead",
          "eof",
          "encoding",
          "text",
        ]) ||
        result["operation"] !== "read-range" ||
        result["encoding"] !== "utf-8" ||
        result["offset"] !== range.offset ||
        result["requestedBytes"] !== range.length ||
        result["bytesRead"] !== bytes.length ||
        bytes.length > range.length ||
        typeof result["eof"] !== "boolean" ||
        (bytes.length < range.length && !result["eof"])
      )
        return undefined;
    } else if (
      !hasOnlyKeys(result, ["status", "operation", "text", "revision"]) ||
      result["operation"] !== "read" ||
      result["revision"] !== digest(bytes)
    )
      return undefined;
    return { operation, grantId: grant.id };
  } catch {
    return undefined;
  }
}

/** Edit originals remain receipt-bound and require the current edit grant. */
export function retainedFileEditOriginal(
  input: Parameters<typeof retainedSearchOriginal>[0],
): { readonly operation: ControlObject; readonly grantId: string } | undefined {
  try {
    const original = controlObject(input.value);
    const operation = controlObject(original?.["operation"]);
    const result = controlObject(original?.["result"]);
    if (
      !operation ||
      operation["kind"] !== "managed-file-edit" ||
      !matchesJournalOperation(input.effect, operation)
    )
      return undefined;
    const grantId = nonEmptyText(operation["grantId"], "permission grant id");
    const resource = filePath(input.root, operation["path"]);
    const consentId = `consent:${digest(Buffer.from(JSON.stringify(["edit", input.effect.effectId, resource.path])))}`;
    const grant = permissionGrants(input.root, input.policy).find(
      (candidate) =>
        (candidate.id === grantId || grantId === consentId) &&
        candidate.operations.has("edit") &&
        inside(candidate.directory, resource.path),
    );
    if (!grant) return undefined;
    const expected = operationIdentity({
      root: input.root,
      resource,
      identity: {
        device: nonEmptyText(operation["resourceDevice"], "resource device"),
        inode: nonEmptyText(operation["resourceInode"], "resource inode"),
      },
      execution: executionSnapshot({
        profileId: input.profileId,
        runId: nonEmptyText(operation["runId"], "run id"),
        generation: nonEmptyText(operation["generation"], "generation"),
        configRevision: nonEmptyText(operation["configRevision"], "configuration revision"),
      }),
      scope: input.scope,
      grantId,
    });
    if (Object.entries(expected).some(([key, value]) => operation[key] !== value)) return undefined;
    if (
      !isExpiredOriginal(input.value) &&
      (!result ||
        result["status"] !== "completed" ||
        result["operation"] !== "edit" ||
        typeof result["diff"] !== "string")
    )
      return undefined;
    return { operation, grantId: grant.id };
  } catch {
    return undefined;
  }
}

export async function reuseStoredSearchResult(input: {
  readonly originalStore: OriginalStore;
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly effect: JournalEffect;
  readonly callId: string;
  readonly root: string;
  readonly resource: { readonly path: string; readonly relativePath: string };
  readonly execution: ManagedFileExecution;
  readonly grantId: string;
  readonly query: string;
  readonly range: FileReadRange;
  readonly maxResults: number;
}): Promise<ManagedFileToolResult | undefined> {
  const original = await input.originalStore.read(input.effect);
  if (original === undefined) return undefined;
  const stored = storedSearchResult(original, input);
  if (!stored) {
    throw new JournalConflictError("effect identity was already recorded with different content");
  }
  const intent = await input.journal.recordIntent(input.scope, input.callId, stored.operation);
  if (
    intent.created ||
    !intent.effect ||
    intent.effect.operationDigest !== input.effect.operationDigest
  ) {
    return undefined;
  }
  return stored.result;
}
