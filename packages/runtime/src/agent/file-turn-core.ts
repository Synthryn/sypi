import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { Journal, JournalScope, OpenJournal } from "../storage/journal.ts";
import { MAX_FILE_READ_BYTES, type FileReadRange } from "../tools/file-read.ts";
import {
  validateFileSearchQuery,
  validateFileSearchRange,
  validateFileSearchResultLimit,
} from "../tools/file-search.ts";
import {
  validateManagedFileRelativePath,
  validateManagedFileReplacement,
  type ManagedFileToolResult,
} from "../tools/managed-files.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

export interface FileTurnToolResult {
  readonly callId: string;
  readonly result: ManagedFileToolResult;
}

export type FileToolCall =
  | { readonly kind: "read"; readonly callId: string; readonly path: string }
  | {
      readonly kind: "search";
      readonly callId: string;
      readonly path: string;
      readonly query: string;
      readonly range: FileReadRange;
      readonly maxResults: number;
    }
  | {
      readonly kind: "edit";
      readonly callId: string;
      readonly path: string;
      readonly expectedRevision: string;
      readonly replacement: string;
    }
  | {
      readonly kind: "write";
      readonly callId: string;
      readonly path: string;
      readonly mode: "create" | "replace";
      readonly expectedRevision: string | null;
      readonly content: string;
    };

export interface ProviderFileToolCall {
  readonly callId: string;
  readonly itemId: string;
  readonly name: string;
  readonly arguments: string | ControlObject;
}

export type FileToolBatch =
  | { readonly status: "valid"; readonly calls: readonly FileToolCall[] }
  | {
      readonly status: "invalid";
      readonly reason: "malformed-call" | "duplicate-call" | "unsupported-tool";
    };

export type FileToolBatchExecution =
  | { readonly status: "completed"; readonly toolResults: readonly FileTurnToolResult[] }
  | { readonly status: "reconcile"; readonly toolResults: readonly FileTurnToolResult[] };

const RESERVED_CALL_IDS = new Set([
  "__sypi_file_turn_provider_initial__",
  "__sypi_file_turn_provider_continuation__",
]);
const RESERVED_CALL_PREFIXES = [
  "__sypi_file_loop_provider_round_",
  "__sypi_messages_file_loop_round_",
  "__sypi_generate_content_file_loop_round_",
];
const REVISION = /^sha256:[0-9a-f]{64}$/u;

interface ActiveTurn {
  readonly journal: Journal;
  readonly provider: "responses" | "messages" | "generate-content";
  readonly signature: readonly unknown[];
  readonly promise: Promise<unknown>;
}

interface SessionTurns {
  tail: Promise<void>;
  suspended: boolean;
}

const activeTurns = new WeakMap<AdmittedSubmission["admission"], ActiveTurn>();
// ponytail: process-local FIFO only; cross-process ownership needs a durable admission owner.
const sessionTurns = new WeakMap<Journal, Map<string, SessionTurns>>();

function isObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function argumentsObject(value: string | ControlObject): ControlObject | undefined {
  let source: string | undefined;
  try {
    source = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (source === undefined) return undefined;
  try {
    const parsed = parseControlFrame(new TextEncoder().encode(`${source}\n`)).value;
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function prepareFileToolBatch(
  calls: readonly ProviderFileToolCall[],
  completedCallIds: ReadonlySet<string> = new Set(),
  allowSearch = false,
  allowWrite = false,
): FileToolBatch {
  const ids = new Set<string>();
  const items = new Set<string>();
  const parsed: FileToolCall[] = [];
  for (const call of calls) {
    if (
      call.callId.length === 0 ||
      call.callId.length > 256 ||
      call.callId.includes("\0") ||
      call.itemId.length === 0 ||
      call.itemId.length > 256 ||
      call.itemId.includes("\0")
    ) {
      return { status: "invalid", reason: "malformed-call" };
    }
    if (
      ids.has(call.callId) ||
      items.has(call.itemId) ||
      completedCallIds.has(call.callId) ||
      RESERVED_CALL_IDS.has(call.callId) ||
      RESERVED_CALL_PREFIXES.some((prefix) => call.callId.startsWith(prefix))
    ) {
      return { status: "invalid", reason: "duplicate-call" };
    }
    ids.add(call.callId);
    items.add(call.itemId);

    const value = argumentsObject(call.arguments);
    if (!value) return { status: "invalid", reason: "malformed-call" };
    const path = value["path"];
    if (typeof path !== "string") return { status: "invalid", reason: "malformed-call" };
    if (call.name === "read" && hasExactKeys(value, ["path"])) {
      try {
        validateManagedFileRelativePath(path, "file path");
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(Object.freeze({ kind: "read", callId: call.callId, path }));
      continue;
    }
    if (call.name === "edit" && hasExactKeys(value, ["path", "expectedRevision", "replacement"])) {
      const expectedRevision = value["expectedRevision"];
      const replacement = value["replacement"];
      if (
        typeof expectedRevision !== "string" ||
        !REVISION.test(expectedRevision) ||
        typeof replacement !== "string"
      ) {
        return { status: "invalid", reason: "malformed-call" };
      }
      try {
        validateManagedFileRelativePath(path, "file path");
        validateManagedFileReplacement(replacement);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "edit",
          callId: call.callId,
          path,
          expectedRevision,
          replacement,
        }),
      );
      continue;
    }
    if (call.name === "write") {
      if (!allowWrite) return { status: "invalid", reason: "unsupported-tool" };
      if (!hasExactKeys(value, ["path", "mode", "expectedRevision", "content"])) {
        return { status: "invalid", reason: "malformed-call" };
      }
      const modeValue = value["mode"];
      const expectedRevisionValue = value["expectedRevision"];
      const content = value["content"];
      let mode: "create" | "replace";
      let expectedRevision: string | null;
      if (modeValue === "create" && expectedRevisionValue === "target-absent") {
        mode = "create";
        expectedRevision = null;
      } else if (
        modeValue === "replace" &&
        typeof expectedRevisionValue === "string" &&
        REVISION.test(expectedRevisionValue)
      ) {
        mode = "replace";
        expectedRevision = expectedRevisionValue;
      } else {
        return { status: "invalid", reason: "malformed-call" };
      }
      if (typeof content !== "string") {
        return { status: "invalid", reason: "malformed-call" };
      }
      try {
        validateManagedFileRelativePath(path, "file path");
        validateManagedFileReplacement(content);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "write",
          callId: call.callId,
          path,
          mode,
          expectedRevision,
          content,
        }),
      );
      continue;
    }
    if (call.name === "search") {
      if (!allowSearch) return { status: "invalid", reason: "unsupported-tool" };
      if (!hasExactKeys(value, ["path", "query", "range", "maxResults"])) {
        return { status: "invalid", reason: "malformed-call" };
      }
      const query = value["query"];
      const rangeValue = value["range"];
      if (
        typeof query !== "string" ||
        rangeValue === undefined ||
        !isObject(rangeValue) ||
        !hasExactKeys(rangeValue, ["offset", "length"])
      ) {
        return { status: "invalid", reason: "malformed-call" };
      }
      const offset = rangeValue["offset"];
      const length = rangeValue["length"];
      if (offset === undefined || length === undefined) {
        return { status: "invalid", reason: "malformed-call" };
      }
      let range: FileReadRange;
      let maxResults: number;
      try {
        validateManagedFileRelativePath(path, "file path");
        validateFileSearchQuery(query);
        range = validateFileSearchRange({ offset, length });
        if (range.length > MAX_FILE_READ_BYTES) {
          throw new RangeError(`file search range must not exceed ${MAX_FILE_READ_BYTES} bytes`);
        }
        maxResults = validateFileSearchResultLimit(value["maxResults"]);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "search",
          callId: call.callId,
          path,
          query,
          range: Object.freeze(range),
          maxResults,
        }),
      );
      continue;
    }
    if (
      call.name !== "read" &&
      call.name !== "edit" &&
      call.name !== "search" &&
      call.name !== "write"
    ) {
      return { status: "invalid", reason: "unsupported-tool" };
    }
    return { status: "invalid", reason: "malformed-call" };
  }
  return { status: "valid", calls: Object.freeze(parsed) };
}

export async function executeFileToolBatch(
  admitted: AdmittedSubmission,
  calls: readonly FileToolCall[],
  signal?: AbortSignal,
): Promise<FileToolBatchExecution> {
  const toolResults: FileTurnToolResult[] = [];
  for (const call of calls) {
    if (signal?.aborted) return { status: "reconcile", toolResults: Object.freeze(toolResults) };
    let toolResult: ManagedFileToolResult;
    try {
      if (call.kind === "read") {
        toolResult = await admitted.tools.read({ callId: call.callId, path: call.path });
      } else if (call.kind === "search") {
        toolResult = await admitted.tools.search({
          callId: call.callId,
          path: call.path,
          query: call.query,
          range: call.range,
          maxResults: call.maxResults,
        });
      } else if (call.kind === "edit") {
        toolResult = await admitted.tools.edit({
          callId: call.callId,
          path: call.path,
          expectedRevision: call.expectedRevision,
          replacement: call.replacement,
        });
      } else {
        const write = admitted.tools.write;
        toolResult = write
          ? await write({
              callId: call.callId,
              path: call.path,
              mode: call.mode,
              expectedRevision: call.expectedRevision,
              content: call.content,
            })
          : { status: "denied", reason: "policy" };
      }
    } catch {
      return { status: "reconcile", toolResults: Object.freeze(toolResults) };
    }
    toolResults.push(Object.freeze({ callId: call.callId, result: toolResult }));
    if (toolResult.status === "reconcile") {
      return { status: "reconcile", toolResults: Object.freeze(toolResults) };
    }
  }
  return { status: "completed", toolResults: Object.freeze(toolResults) };
}

export function serializeFileToolResult(toolResult: ManagedFileToolResult): string {
  const output = JSON.stringify(toolResult);
  if (output === undefined) throw new TypeError("file tool result is not JSON-compatible");
  return output;
}

export function freezeFileTurnValue<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeFileTurnValue(child);
  return Object.freeze(value);
}

function snapshotFileTurnScope(scope: JournalScope): JournalScope {
  return Object.freeze({
    identity: Object.freeze({ ...scope.identity }),
    clientId: scope.clientId,
    submissionId: scope.submissionId,
  });
}

function sessionKey(scope: JournalScope): string {
  return JSON.stringify([
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
  ]);
}

function sameSignature(left: readonly unknown[], right: readonly unknown[]): boolean {
  return (
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
  );
}

export function runSharedFileTurn<Result>(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly provider: "responses" | "messages" | "generate-content";
  readonly signature: readonly unknown[];
  readonly prepare: () => Promise<void>;
  readonly execute: (scope: JournalScope) => Promise<Result>;
  readonly shouldSuspend: (result: Result) => boolean;
  readonly suspendedResult: () => Result;
  readonly conflictResult: (input: {
    readonly sameProvider: boolean;
    readonly previous: unknown;
  }) => Result;
}): Promise<Result> {
  const { admitted, journal, provider } = input;
  const scope = snapshotFileTurnScope(admitted.admission.scope);
  const signature = Object.freeze([...input.signature]);
  const existing = activeTurns.get(admitted.admission);
  if (existing) {
    if (
      existing.journal === journal &&
      existing.provider === provider &&
      sameSignature(existing.signature, signature)
    ) {
      return existing.promise as Promise<Result>;
    }
    return existing.promise.then((previous) =>
      input.conflictResult({ sameProvider: existing.provider === provider, previous }),
    );
  }

  let sessions = sessionTurns.get(journal);
  if (!sessions) {
    sessions = new Map();
    sessionTurns.set(journal, sessions);
  }
  const key = sessionKey(scope);
  let session = sessions.get(key);
  if (!session) {
    session = { tail: Promise.resolve(), suspended: false };
    sessions.set(key, session);
  }

  const promise = session.suspended
    ? Promise.resolve(input.suspendedResult())
    : session.tail.then(async () => {
        if (session.suspended) return input.suspendedResult();
        await input.prepare();
        const turn = await input.execute(scope);
        if (input.shouldSuspend(turn)) session.suspended = true;
        return turn;
      });
  const tail = promise.then(
    () => {
      if (session.tail === tail && !session.suspended) sessions.delete(key);
      return undefined;
    },
    () => {
      session.suspended = true;
      return undefined;
    },
  );
  session.tail = tail;
  activeTurns.set(admitted.admission, { journal, provider, signature, promise });
  return promise;
}
