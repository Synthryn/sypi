import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { isAbsolute, resolve } from "node:path";
import { parseControlFrame, type ControlValue } from "../../../protocol/src/session-contract.ts";
import * as journalWorkerModule from "./journal-worker.ts";
import {
  decodeConversationCut,
  decodeConversationRecord,
  prepareConversationCut,
  prepareConversationCutRead,
  prepareConversationScope,
  prepareConversationWrite,
  type ConversationRecord,
  type ConversationRecordInput,
  type ConversationRequestCut,
  type ConversationRequestCutInput,
  type ConversationScope,
  type ConversationStore,
  type StoredConversationCut,
  type StoredConversationRecord,
} from "./conversation.ts";
import type {
  ConversationCompletion,
  JournalBuild,
  JournalCommand,
  JournalEffect,
  JournalMessage,
  JournalRequest,
  JournalScope,
  JournalSubmission,
  JournalTransition,
  EffectOutcome,
} from "./journal-worker.ts";

// Keep worker source in the selected input closure; its main-thread branch is inert.
void journalWorkerModule;

export type {
  ConversationRecord,
  ConversationRecordInput,
  ConversationRequestCut,
  ConversationRequestCutInput,
  ConversationScope,
  ConversationStore,
  EffectOutcome,
  JournalBuild,
  JournalEffect,
  JournalScope,
  JournalSubmission,
};

export interface Journal {
  readonly build: JournalBuild;
  admit(input: {
    readonly scope: JournalScope;
    readonly payload: ControlValue;
  }): Promise<JournalTransition>;
  /** Records a boundary only; it does not authorize or execute the described operation. */
  recordIntent(
    scope: JournalScope,
    effectId: string,
    operation: ControlValue,
  ): Promise<JournalTransition>;
  recordResult(
    scope: JournalScope,
    effectId: string,
    outcome: EffectOutcome,
  ): Promise<JournalTransition>;
  readSubmission(scope: JournalScope): Promise<JournalSubmission | undefined>;
  lastSequence(): Promise<string>;
  close(): Promise<void>;
}

export interface OpenJournal extends Journal {
  readonly conversation: ConversationStore;
}

export class JournalConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JournalConflictError";
  }
}

const CLOSE_ACK_TIMEOUT_MS = 250;
const WORKER_EXIT_TIMEOUT_MS = 500;
const WORKER_TERMINATION_TIMEOUT_MS = 1500;

function bounded<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function checkedScope(scope: JournalScope): JournalScope {
  const fields = [
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
  ];
  if (
    fields.some((value) => typeof value !== "string" || value.length === 0 || value.length > 256)
  ) {
    throw new TypeError("journal identity fields must be non-empty strings up to 256 characters");
  }
  return scope;
}

function digest(value: ControlValue): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "number" && !Number.isFinite(item)) {
        throw new TypeError("journal payload numbers must be finite");
      }
      return item;
    });
  } catch {
    throw new TypeError("journal payload must be JSON-compatible");
  }
  if (json === undefined) throw new TypeError("journal payload must be JSON-compatible");
  const parsed = parseControlFrame(new TextEncoder().encode(`${json}\n`));
  return createHash("sha256").update(parsed.logicalIdentity).digest("hex");
}

function responseError(name: string, message: string): Error {
  if (name === "JournalConflictError") return new JournalConflictError(message);
  const error = new Error(message);
  error.name = name;
  return error;
}

/**
 * Opens the internal journal candidate. The caller must supply a local-filesystem path;
 * WAL does not support network filesystems, and this candidate makes no power-loss claim.
 */
export async function openJournal(databasePath: string): Promise<OpenJournal> {
  if (!isAbsolute(databasePath) || databasePath.includes("\0")) {
    throw new TypeError("journal database path must be an absolute file path");
  }

  const worker = new Worker(new URL("./journal-worker.ts", import.meta.url), {
    workerData: { kind: "sypi-journal-candidate", databasePath: resolve(databasePath) },
  });
  const send = worker.postMessage.bind(worker);
  let phase: "starting" | "open" | "closing" | "closed" | "failed" = "starting";
  let failure: Error | undefined;
  let nextId = 0;
  let closeRequestId: number | undefined;
  let closeAcknowledged = false;
  let exitCode: number | undefined;
  let readyResolve!: (build: JournalBuild) => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<JournalBuild>((resolveReady, rejectReady) => {
    readyResolve = resolveReady;
    readyReject = rejectReady;
  });
  const pending = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  const exited = new Promise<number>((resolveExit) => worker.once("exit", resolveExit));

  const fail = (error: Error) => {
    if (phase === "closed" || phase === "failed") return;
    phase = "failed";
    failure = error;
    readyReject(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };

  worker.on("message", (message: JournalMessage) => {
    if (message.kind === "ready") {
      if (phase !== "starting") return;
      phase = "open";
      readyResolve(message.build);
      return;
    }
    if (message.kind === "fatal") {
      fail(responseError(message.error.name, message.error.message));
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(responseError(message.error.name, message.error.message));
    else {
      if (message.id === closeRequestId) closeAcknowledged = true;
      request.resolve(message.value);
    }
  });
  worker.on("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));
  worker.on("exit", (code) => {
    exitCode = code;
    if (phase === "closing" && closeAcknowledged && code === 0) phase = "closed";
    else if (phase !== "closed")
      fail(new Error(`journal worker exited unexpectedly with code ${code}`));
  });

  const request = <T>(command: JournalCommand): Promise<T> => {
    if (failure) return Promise.reject(failure);
    if (phase !== "open" && command.type !== "close") {
      return Promise.reject(new Error("journal worker is not open"));
    }
    const id = ++nextId;
    if (command.type === "close") {
      closeRequestId = id;
      closeAcknowledged = false;
    }
    return new Promise<T>((resolveRequest, rejectRequest) => {
      pending.set(id, { resolve: (value) => resolveRequest(value as T), reject: rejectRequest });
      try {
        send({ ...command, id } satisfies JournalRequest);
      } catch (error) {
        pending.delete(id);
        rejectRequest(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  const terminateOwnedWorker = async () => {
    if (exitCode !== undefined) return;
    try {
      await bounded(
        worker.terminate(),
        WORKER_TERMINATION_TIMEOUT_MS,
        "journal worker termination timed out",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_WORKER_NOT_RUNNING") throw error;
      await bounded(exited, WORKER_TERMINATION_TIMEOUT_MS, "journal worker exit was not observed");
    }
  };

  const build = await ready;
  let closePromise: Promise<void> | undefined;
  const conversation: ConversationStore = {
    appendRecord: async (input) => {
      const write = prepareConversationWrite(input);
      const record = await request<StoredConversationRecord>({
        type: "conversation-append",
        write,
      });
      return decodeConversationRecord(record);
    },
    completeSubmission: async (unverifiedScope) => {
      const scope = prepareConversationScope(unverifiedScope);
      const completion = await request<ConversationCompletion>({
        type: "conversation-complete",
        scope,
      });
      return completion.completed;
    },
    captureRequestCut: async (input) => {
      const cut = prepareConversationCut(input);
      const stored = await request<StoredConversationCut>({
        type: "conversation-capture-cut",
        request: cut,
      });
      return decodeConversationCut(stored);
    },
    readRequestCut: async (unverifiedScope, unverifiedRequestId) => {
      const { scope, requestId } = prepareConversationCutRead({
        ...unverifiedScope,
        requestId: unverifiedRequestId,
      });
      const stored = await request<StoredConversationCut | undefined>({
        type: "conversation-read-cut",
        scope,
        requestId,
      });
      return stored === undefined ? undefined : decodeConversationCut(stored);
    },
  };
  return {
    build,
    conversation,
    admit: async ({ scope: unverifiedScope, payload }) => {
      const scope = checkedScope(unverifiedScope);
      return request<JournalTransition>({ type: "admit", scope, payloadDigest: digest(payload) });
    },
    recordIntent: async (unverifiedScope, effectId, operation) => {
      const scope = checkedScope(unverifiedScope);
      if (!effectId || effectId.length > 256)
        throw new TypeError("invalid journal effect identity");
      return request<JournalTransition>({
        type: "intent",
        scope,
        effectId,
        operationDigest: digest(operation),
      });
    },
    recordResult: async (unverifiedScope, effectId, outcome) => {
      const scope = checkedScope(unverifiedScope);
      if (!effectId || effectId.length > 256)
        throw new TypeError("invalid journal effect identity");
      if (!["completed", "failed", "cancelled"].includes(outcome)) {
        throw new TypeError("invalid journal effect outcome");
      }
      return request<JournalTransition>({ type: "result", scope, effectId, outcome });
    },
    readSubmission: async (unverifiedScope) => {
      const scope = checkedScope(unverifiedScope);
      return request<JournalSubmission | undefined>({ type: "read", scope });
    },
    lastSequence: () => request<string>({ type: "last-sequence" }),
    close: () => {
      if (closePromise) return closePromise;
      if (phase === "closed") return Promise.resolve();
      if (phase !== "open")
        return Promise.reject(failure ?? new Error("journal worker is not open"));
      phase = "closing";
      closePromise = (async () => {
        try {
          await bounded(
            request<void>({ type: "close" }),
            CLOSE_ACK_TIMEOUT_MS,
            "journal worker close acknowledgement timed out",
          );
          const code = await bounded(
            exited,
            WORKER_EXIT_TIMEOUT_MS,
            "journal worker exit timed out after close acknowledgement",
          );
          if (code !== 0) throw new Error(`journal worker exited with code ${code}`);
          phase = "closed";
        } catch (reason) {
          const error = reason instanceof Error ? reason : new Error(String(reason));
          fail(error);
          try {
            await terminateOwnedWorker();
          } catch (terminationError) {
            const detail =
              terminationError instanceof Error
                ? terminationError.message
                : String(terminationError);
            throw new Error(`${error.message}; ${detail}`, { cause: terminationError });
          }
          throw error;
        }
      })();
      return closePromise;
    },
  };
}
