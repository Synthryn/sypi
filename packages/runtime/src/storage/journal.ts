import type { ConversationFork, ConversationForkInput, linkHandoff } from "./conversation-fork.ts";
import type { ConversationImport, ConversationImportInput, PackSource } from "./session-pack.ts";
import type { SessionForkLink as ForkLink } from "../../../protocol/src/session-fork.ts";
import type { HistoryPosition, HistoryRead } from "../sessions/history-page.ts";
import type { SessionFolder } from "./session-home.ts";
import {
  catalogSequence,
  parseSessionMetadata,
  type SessionMetadata,
  type ContextBlock,
  type ContextDropResult,
  type SessionDeleteResult,
  parseSessionMetadataResult,
  prepareSessionMetadataValues,
  type SessionCatalogPage,
  type SessionCatalogQuery,
  type SessionMetadataResult,
  type SessionMetadataValues,
} from "../../../protocol/src/session-catalog.ts";
import type { ChildWorkStore } from "./child-work.ts";
import type { CompactionStore, CompactionCheckpoint, CompactionAttempt } from "./compaction.ts";
import type { GrantStore, AuthoritySnapshot, ConsentReceipt } from "../permissions/grants.ts";
import { randomBytes } from "node:crypto";
import { Worker } from "node:worker_threads";
import { disableWasmCodeGcOnNode24 } from "../wasm-code-gc.ts";
import { isAbsolute, resolve } from "node:path";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { type ControlValue } from "../../../protocol/src/session-contract.ts";
import * as journalWorkerModule from "./journal-worker.ts";
import { pagingMethods } from "./journal/paging.ts";
import { type SessionFilter, type FilteredSessionPage } from "./session-filter-pages.ts";
import { type ConversationAdmissionPage } from "./conversation-admissions.ts";
import { type ConversationTextPage } from "./conversation-text.ts";
import { type ConversationSearchPage } from "./conversation-search.ts";
import {
  searchSessions,
  type SessionSearchMask,
  type SessionSearchRequest,
  type SessionSearchResult,
} from "./session-search.ts";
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
  type ConversationSegment,
  type ConversationStore,
  type StoredConversationCut,
  type StoredConversationRecord,
} from "./conversation.ts";
import {
  MAX_JOURNAL_DISCOVERY_RESULTS,
  type AdmissionMetadata,
  type RecordedSessionSummary,
  type ConversationCompletion,
  type JournalDiscoveryBatch,
  type JournalDiscoverySubmission,
  type JournalBuild,
  type JournalCommand,
  type JournalEffect,
  type JournalMessage,
  type JournalRequest,
  type JournalScope,
  type JournalSessionDiscoveryScope,
  type JournalSessionDiscoveryBatch,
  type JournalSubmission,
  type JournalTransition,
  type EffectOutcome,
  type JournalEnqueue,
  type JournalQueueReceipt,
  type JournalQueueState,
  type JournalApprovalReceipt,
  type JournalFrozenSelection,
} from "./journal/types.ts";
import {
  JournalConflictError,
  bounded,
  checkedDiscoveryBatch,
  checkedDiscoveryTarget,
  checkedScope,
  checkedSessionDiscoveryBatch,
  checkedSessionDiscoveryScope,
  digest,
  journalPayload,
  parseJournalMessage,
  responseError,
  validIdentifier,
  validSequence,
  validSequenceCut,
} from "./journal/validators.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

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
  JournalDiscoveryBatch,
  JournalDiscoverySubmission,
  JournalEffect,
  JournalScope,
  JournalSubmission,
  JournalEnqueue,
  JournalQueueReceipt,
  JournalQueueState,
  JournalApprovalReceipt,
  JournalFrozenSelection,
};

export { JournalConflictError, MAX_JOURNAL_DISCOVERY_RESULTS };

export interface Journal {
  readonly build: JournalBuild;
  admit(input: {
    readonly scope: JournalScope;
    readonly payload: ControlValue;
    readonly enqueue?: JournalEnqueue;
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
  discoverSubmissions(
    identity: EventHistoryIdentity,
    clientId: string | null,
  ): Promise<JournalDiscoveryBatch>;
  lastSequence(): Promise<string>;
  /**
   * Rejects on a missing close ACK even if forced termination succeeds.
   * Appends a termination failure only when that bounded cleanup also fails.
   * Repeated calls return the same settled outcome.
   */
  close(): Promise<void>;
}

export interface OpenJournal extends Journal {
  readonly conversation: ConversationStore;
  readonly compaction: CompactionStore;
  readonly children: ChildWorkStore;
  /** Notes a provider request now and returns the time of the session's previous one, if any; `null` only reads it. */
  stampProviderRequest(
    identity: EventHistoryIdentity,
    nowMs: number | null,
  ): Promise<number | undefined>;
}

/** Private durable queue authority; ordinary conversation consumers need only OpenJournal. */
export interface QueueJournal extends OpenJournal {
  /** Admission-ordered, bounded enumeration across all clients and profile definitions. */
  pageQueue(
    scope: Pick<EventHistoryIdentity, "runtimeId" | "historyId">,
    afterSequence?: string,
  ): Promise<{
    readonly receipts: readonly JournalQueueReceipt[];
    readonly nextSequence: string | undefined;
  }>;
  readQueue(scope: JournalScope): Promise<JournalQueueReceipt | undefined>;
  readApprovals(scope: JournalScope): Promise<readonly JournalApprovalReceipt[]>;
  transitionQueue(input: {
    readonly scope: JournalScope;
    readonly expectedVersion: string;
    readonly state: JournalQueueState;
    /** True only after the runtime revalidates the frozen selection and current authority. */
    readonly revalidated?: boolean;
  }): Promise<JournalQueueReceipt>;
  resolveApproval(input: {
    readonly scope: JournalScope;
    readonly approvalId: string;
    readonly target: ControlValue;
    readonly decision: JournalApprovalReceipt["decision"];
  }): Promise<JournalApprovalReceipt>;
}

interface JournalSubmissionPage {
  readonly submissions: readonly JournalDiscoverySubmission[];
  readonly cursor: string;
  readonly nextCursor: string | undefined;
}

// A healthy worker acknowledges close as soon as queued work drains; only a wedged one reaches
// these bounds, so they are generous enough that host load never fails a live close.
const CLOSE_ACK_TIMEOUT_MS = 5_000;

const WORKER_EXIT_TIMEOUT_MS = 5_000;

const WORKER_TERMINATION_TIMEOUT_MS = 1500;

/** Internal readback check; never records or authorizes an effect. */
export function matchesJournalOperation(effect: JournalEffect, operation: ControlValue): boolean {
  try {
    return digest(operation) === effect.operationDigest;
  } catch {
    return false;
  }
}

interface JournalSessionPage {
  readonly sessions: readonly EventHistoryIdentity[];
  readonly nextCursor: string | undefined;
  readonly truncated: boolean;
}

export interface PrivateJournal extends QueueJournal {
  readonly grants: GrantStore;
  /** Owner-only read across client instances within the exact runtime/history/session. */
  readUserSubmission(
    identity: EventHistoryIdentity,
    submissionId: string,
  ): Promise<JournalSubmission | undefined>;
  pageConversationAdmissions(
    identity: EventHistoryIdentity,
    clientId: string | null,
    cursor?: string,
  ): Promise<ConversationAdmissionPage>;
  /** Copies a session's history up to one message into a session that has none; see `forkConversation`. */
  forkConversation(input: ConversationForkInput): Promise<ConversationFork>;
  /** The completed conversation of one session as plain rows, for a session pack; see `readPackSource`. */
  readSessionPack(identity: EventHistoryIdentity, profileId: string): Promise<PackSource>;
  /** The session of this journal that holds, or was imported from, `sourceSessionId`. */
  findPackedSession(
    identity: Pick<EventHistoryIdentity, "runtimeId" | "historyId">,
    sourceSessionId: string,
  ): Promise<string | undefined>;
  /** Copies a pack's conversation into a session that has none; see `importConversation`. */
  importSessionPack(input: ConversationImportInput): Promise<ConversationImport>;
  /** Erases one session's own stored data; see `purgeSession`. The caller refuses the served session. */
  deleteSession(
    identity: EventHistoryIdentity,
  ): Promise<SessionDeleteResult & { readonly helpers?: readonly string[] }>;
  /** The blocks of a session's saved conversation with their sizes; see `readContextBlocks`. */
  readContextBlocks(identity: EventHistoryIdentity): Promise<readonly ContextBlock[]>;
  /** Leaves one completed turn, or with `null` every one, out of future requests; see `dropContext`. */
  dropContext(identity: EventHistoryIdentity, turnId: string | null): Promise<ContextDropResult>;
  readForkLinks(): Promise<readonly ForkLink[]>;
  /** Fixes the session's home profile the first time it admits work; a later call changes nothing. */
  recordSessionHome(identity: EventHistoryIdentity, homeProfileId: string): Promise<void>;
  /** The recorded home profile; `undefined` for a session that has none (a legacy one). */
  readSessionHome(identity: EventHistoryIdentity): Promise<string | undefined>;
  /** The session's state JSON; `undefined` for a session with no row. */
  readSessionState(identity: EventHistoryIdentity): Promise<string | undefined>;
  /** Replaces the session's state; a session with no row is homed on `homeProfileId`. */
  writeSessionState(
    identity: EventHistoryIdentity,
    homeProfileId: string,
    stateJson: string,
  ): Promise<void>;
  /** The session of `profileId` that admitted work most recently, among those `folder` admits. */
  latestSessionOf(
    scope: { readonly runtimeId: string; readonly historyId: string },
    profileId: string,
    folder?: SessionFolder,
  ): Promise<string | undefined>;
  /** The private sessions in `folder` that hold messages or `!` commands, of every profile. */
  privateSessionsIn(
    scope: { readonly runtimeId: string; readonly historyId: string },
    folder: SessionFolder,
  ): Promise<readonly string[]>;
  /** Every private session and the helper agents it started, each with that session's id. */
  privateSessions(scope: {
    readonly runtimeId: string;
    readonly historyId: string;
  }): Promise<readonly { readonly id: string; readonly owner: string }[]>;
  /** Whether the client instance sent a message in a session that works in `directory`. */
  clientWorkedIn(
    scope: { readonly runtimeId: string; readonly historyId: string },
    clientId: string,
    directory: string,
  ): Promise<boolean>;
  /** Searches the newest sessions of `profileId`; see `searchSessions`. */
  searchSessions(
    scope: { readonly runtimeId: string; readonly historyId: string },
    profileId: string,
    request: SessionSearchRequest,
    mask: SessionSearchMask,
  ): Promise<SessionSearchResult>;
  /** Creates the session `targetSessionId` as a handoff from `identity`'s, homed on `targetProfileId`; refuses a target that already has a link. */
  linkHandoff(input: Parameters<typeof linkHandoff>[1]): Promise<void>;
  pageConversationHistory(
    identity: EventHistoryIdentity,
    profileId: string,
    before: HistoryPosition | null,
    limit: number,
    beforeMessageId?: string,
  ): Promise<HistoryRead>;
  pageConversationText(
    scope: ConversationScope,
    cursor?: string,
  ): Promise<ConversationTextPage | undefined>;
  readAdmissionMetadata(scope: ConversationScope): Promise<AdmissionMetadata | undefined>;
  readLatestAdmission(
    identity: EventHistoryIdentity,
    clientId: string | null,
  ): Promise<RecordedSessionSummary | undefined>;
  discoverSessions(scope: JournalSessionDiscoveryScope): Promise<JournalSessionDiscoveryBatch>;
  pageSessions(scope: JournalSessionDiscoveryScope, cursor?: string): Promise<JournalSessionPage>;
  /**
   * `folder` lists only sessions recorded in that folder, plus those that recorded none, which any
   * folder may still take up.
   */
  pageSessionCatalog(
    scope: JournalSessionDiscoveryScope,
    query: SessionCatalogQuery,
    cursor?: string,
    folder?: string | null,
  ): Promise<SessionCatalogPage>;
  getSessionMetadata(
    scope: JournalSessionDiscoveryScope,
    identity: EventHistoryIdentity,
  ): Promise<SessionMetadata | null>;
  updateSessionMetadata(
    scope: JournalSessionDiscoveryScope,
    identity: EventHistoryIdentity,
    expectedRevision: string,
    values: SessionMetadataValues,
  ): Promise<SessionMetadataResult>;
  pageFilteredSessions(
    scope: JournalSessionDiscoveryScope,
    filter: SessionFilter,
    cursor?: string,
  ): Promise<FilteredSessionPage>;
  searchConversationMessages(
    scope: JournalSessionDiscoveryScope,
    query: string,
    cursor?: string,
    /** Ids of sessions whose messages are left out. */
    without?: readonly string[],
  ): Promise<ConversationSearchPage>;
  pageSubmissions(
    identity: EventHistoryIdentity,
    clientId: string | null,
    cursor?: string,
  ): Promise<JournalSubmissionPage>;
}

/**
 * Opens the internal journal candidate. The caller must supply a local-filesystem path;
 * WAL does not support network filesystems, and this candidate makes no power-loss claim.
 */
export async function openJournal(databasePath: string): Promise<PrivateJournal> {
  if (!isAbsolute(databasePath) || databasePath.includes("\0")) {
    throw new TypeError("journal database path must be an absolute file path");
  }

  disableWasmCodeGcOnNode24();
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
    {
      readonly type: JournalCommand["type"];
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  // This reader-local MAC binds pagination metadata; it grants no journal authority.
  const sessionPageCursorKey = randomBytes(32);
  const exited = new Promise<number>((resolveExit) => worker.once("exit", resolveExit));

  const fail = (error: Error) => {
    if (phase === "closed" || phase === "failed") return;
    phase = "failed";
    failure = error;
    sessionPageCursorKey.fill(0);
    readyReject(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };

  worker.on("message", (frame: unknown) => {
    let message: JournalMessage;
    try {
      message = parseJournalMessage(frame);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      return;
    }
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
      pending.set(id, {
        type: command.type,
        resolve: (value) => resolveRequest(value as T),
        reject: rejectRequest,
      });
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
    readLatestAssistantText: async (unverifiedScope) => {
      const scope = prepareConversationScope(unverifiedScope);
      const text = await request<unknown>({ type: "conversation-read-assistant-text", scope });
      if (text !== undefined && (typeof text !== "string" || Buffer.byteLength(text) > 1_048_576)) {
        throw new Error("journal worker returned invalid assistant display text");
      }
      return text;
    },
    readSegments: async (unverifiedScope) => {
      const scope = prepareConversationScope(unverifiedScope);
      return request<readonly ConversationSegment[]>({ type: "conversation-read-segments", scope });
    },
    appendRecord: async (input) => {
      const write = prepareConversationWrite(input);
      const record = await request<StoredConversationRecord>({
        type: "conversation-append",
        write,
      });
      return decodeConversationRecord(record);
    },
    completeSubmission: async (unverifiedScope, interruptedEffectId, acceptUnknown) => {
      const scope = prepareConversationScope(unverifiedScope);
      if (interruptedEffectId !== undefined && !validIdentifier(interruptedEffectId))
        throw new TypeError("interrupted effect identity is invalid");
      const completion = await request<ConversationCompletion>({
        type: "conversation-complete",
        scope,
        ...(interruptedEffectId === undefined ? {} : { interruptedEffectId }),
        ...(acceptUnknown === true ? { acceptUnknown } : {}),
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
    grants: {
      read: (profileId) =>
        request<AuthoritySnapshot>({ type: "grant-store", command: { kind: "read", profileId } }),
      approve: (offers, createdAt) =>
        request<ConsentReceipt[]>({
          type: "grant-store",
          command: { kind: "approve", offers, createdAt },
        }),
      withdrawApproval: (receipts, revokedAt) =>
        request<void>({
          type: "grant-store",
          command: { kind: "withdraw-approval", receipts, revokedAt },
        }),
      offer: (offer) => request<void>({ type: "grant-store", command: { kind: "offer", offer } }),
      resolve: (offer, choice, createdAt) =>
        request<ConsentReceipt>({
          type: "grant-store",
          command: { kind: "resolve", offer, choice, createdAt },
        }),
      revoke: (input) =>
        request<AuthoritySnapshot>({ type: "grant-store", command: { kind: "revoke", ...input } }),
      recordLegacy: (profileId, source) =>
        request<void>({ type: "grant-store", command: { kind: "legacy", profileId, source } }),
      setMode: (profileId, mode) =>
        request<void>({ type: "grant-store", command: { kind: "mode", profileId, mode } }),
      migrate: (input) =>
        request<ConsentReceipt>({ type: "grant-store", command: { kind: "migrate", ...input } }),
      starter: (offers, createdAt) =>
        request<ConsentReceipt[]>({
          type: "grant-store",
          command: { kind: "starter", offers, createdAt },
        }),
    },
    build,
    conversation,
    children: {
      read: (parentRunId) =>
        request({ type: "child-store", command: { kind: "read", parentRunId } }),
      readSession: (identity) =>
        request({ type: "child-store", command: { kind: "read-session", identity } }),
      update: (snapshot, expectedVersion) =>
        request({ type: "child-store", command: { kind: "update", snapshot, expectedVersion } }),
      handoff: (receipt) => request({ type: "child-store", command: { kind: "handoff", receipt } }),
    },
    compaction: {
      appendAttempt: (attempt) =>
        request<void>({ type: "compaction", command: { kind: "attempt", attempt } }),
      commit: (checkpoint) =>
        request<CompactionCheckpoint>({
          type: "compaction",
          command: { kind: "commit", checkpoint },
        }),
      latest: (scope) =>
        request<CompactionCheckpoint | undefined>({
          type: "compaction",
          command: { kind: "latest", scope },
        }),
      read: (scope, id) =>
        request<CompactionCheckpoint | undefined>({
          type: "compaction",
          command: { kind: "read", scope, id },
        }),
      attempts: (scope, requestId) =>
        request<readonly CompactionAttempt[]>({
          type: "compaction",
          command: { kind: "attempts", scope, requestId },
        }),
    },
    forkConversation: (input) => request({ type: "conversation-fork", input }),
    readSessionPack: (identity, profileId) =>
      request({ type: "session-pack-read", identity, profileId }),
    findPackedSession: (identity, sourceSessionId) =>
      request({ type: "session-pack-existing", identity, sourceSessionId }),
    importSessionPack: (input) => request({ type: "session-pack-import", input }),
    deleteSession: (identity) => request({ type: "session-delete", identity }),
    readContextBlocks: (identity) => request({ type: "context-blocks", identity }),
    dropContext: (identity, turnId) => request({ type: "context-drop", identity, turnId }),
    stampProviderRequest: async (identity, nowMs) =>
      (await request({ type: "context-stamp-request", identity, nowMs })) ?? undefined,
    readForkLinks: () => request({ type: "conversation-fork-links" }),
    recordSessionHome: (identity, homeProfileId) =>
      request({ type: "session-home-record", identity, homeProfileId }),
    readSessionHome: async (identity) =>
      (await request<string | null>({ type: "session-home-read", identity })) ?? undefined,
    readSessionState: async (identity) =>
      (await request<string | null>({ type: "session-state-read", identity })) ?? undefined,
    writeSessionState: (identity, homeProfileId, stateJson) =>
      request({ type: "session-state-write", identity, homeProfileId, stateJson }),
    latestSessionOf: async (scope, profileId, folder) =>
      (await request<string | null>({
        type: "session-home-latest",
        scope,
        profileId,
        folder: folder ?? null,
      })) ?? undefined,
    privateSessionsIn: (scope, folder) => request({ type: "session-home-private", scope, folder }),
    privateSessions: (scope) => request({ type: "session-private-all", scope }),
    clientWorkedIn: (scope, clientId, directory) =>
      request({ type: "session-home-client", scope, clientId, directory }),
    searchSessions: (scope, profileId, search, mask) =>
      searchSessions(
        {
          sessions: (limit) =>
            request({ type: "session-search-sessions", scope, profileId, limit }),
          records: (sessionId, limit) =>
            request({ type: "session-search-records", scope, profileId, sessionId, limit }),
        },
        search,
        mask,
      ),
    linkHandoff: (input) => request({ type: "conversation-handoff-link", input }),
    pageConversationHistory: (identity, profileId, before, limit, beforeMessageId) =>
      request({
        type: "conversation-history-page",
        identity,
        profileId,
        before,
        limit,
        ...(beforeMessageId === undefined ? {} : { beforeMessageId }),
      }),
    ...pagingMethods({
      request,
      cursorKey: sessionPageCursorKey,
      assertOpen: () => {
        if (phase !== "open") throw failure ?? new Error("journal worker is not open");
      },
    }),
    pageQueue: async (scope, afterSequence = "0") => {
      if (
        !validIdentifier(scope.runtimeId) ||
        !validIdentifier(scope.historyId) ||
        !validSequenceCut(afterSequence)
      )
        throw new TypeError("invalid queue enumeration scope");
      return request({
        type: "queue-page",
        runtimeId: scope.runtimeId,
        historyId: scope.historyId,
        afterSequence,
      });
    },
    admit: async ({ scope: unverifiedScope, payload, enqueue }) => {
      const scope = checkedScope(unverifiedScope);
      const payloadDigest = digest(payload);
      let frozenEnqueue: JournalEnqueue | undefined;
      if (enqueue !== undefined) {
        if (
          !validIdentifier(enqueue.profileId) ||
          !validIdentifier(enqueue.selectionRevision) ||
          !isRecord(enqueue.references) ||
          Object.entries(enqueue.references).some(
            ([key, value]) => !validIdentifier(key) || !validIdentifier(value),
          )
        )
          throw new TypeError("invalid nonsecret enqueue references");
        frozenEnqueue = {
          profileId: enqueue.profileId,
          selectionRevision: enqueue.selectionRevision,
          message: journalPayload(enqueue.message).value,
          references: { ...enqueue.references },
          ...(enqueue.profileRevisions === undefined
            ? {}
            : { profileRevisions: { ...enqueue.profileRevisions } }),
          ...(enqueue.frozenSelection === undefined
            ? {}
            : {
                frozenSelection: structuredClone(enqueue.frozenSelection),
              }),
          ...(enqueue.child === undefined ? {} : { child: structuredClone(enqueue.child) }),
        };
      }
      return request<JournalTransition>({
        type: "admit",
        scope,
        payloadDigest,
        ...(frozenEnqueue === undefined ? {} : { enqueue: frozenEnqueue }),
      });
    },
    readQueue: (scope) =>
      request<JournalQueueReceipt | undefined>({ type: "queue-read", scope: checkedScope(scope) }),
    readApprovals: (scope) =>
      request<readonly JournalApprovalReceipt[]>({
        type: "approval-read",
        scope: checkedScope(scope),
      }),
    transitionQueue: ({ scope, expectedVersion, state, revalidated = false }) => {
      if (
        !validSequence(expectedVersion) ||
        !["queued", "running", "removed", "suspended", "completed", "failed", "cancelled"].includes(
          state,
        )
      )
        throw new TypeError("invalid queue transition");
      return request<JournalQueueReceipt>({
        type: "queue-transition",
        scope: checkedScope(scope),
        expectedVersion,
        state,
        revalidated,
      });
    },
    resolveApproval: ({ scope, approvalId, target, decision }) => {
      if (!validIdentifier(approvalId) || !["approved", "denied", "cancelled"].includes(decision))
        throw new TypeError("invalid approval decision");
      return request<JournalApprovalReceipt>({
        type: "approval-decision",
        scope: checkedScope(scope),
        approvalId,
        targetDigest: digest(target),
        decision,
      });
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
    readUserSubmission: async (identity, submissionId) => {
      checkedScope({ identity, clientId: "validation", submissionId });
      return request<JournalSubmission | undefined>({ type: "user-read", identity, submissionId });
    },
    readAdmissionMetadata: async (unverifiedScope) => {
      const scope = checkedScope(unverifiedScope);
      if (!validIdentifier(unverifiedScope.profileId))
        throw new TypeError("invalid admission profile identity");
      return request<AdmissionMetadata | undefined>({
        type: "admission-metadata",
        scope: { ...scope, profileId: unverifiedScope.profileId },
      });
    },
    discoverSessions: async (unverifiedScope) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      const value = await request<unknown>({ type: "discover-sessions", scope });
      return checkedSessionDiscoveryBatch(value, scope);
    },
    getSessionMetadata: async (unverifiedScope, identity) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      checkedDiscoveryTarget(identity, scope.clientId);
      if (identity.runtimeId !== scope.runtimeId || identity.historyId !== scope.historyId)
        throw new TypeError("invalid session metadata target");
      const value = await request<unknown>({ type: "session-metadata-read", scope, identity });
      return value === null ? null : parseSessionMetadata(value);
    },
    updateSessionMetadata: async (
      unverifiedScope,
      identity,
      expectedRevision,
      unverifiedValues,
    ) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      checkedDiscoveryTarget(identity, scope.clientId);
      if (
        identity.runtimeId !== scope.runtimeId ||
        identity.historyId !== scope.historyId ||
        !catalogSequence(expectedRevision)
      )
        throw new TypeError("invalid session metadata target");
      const values = prepareSessionMetadataValues(unverifiedValues);
      return parseSessionMetadataResult(
        await request<unknown>({
          type: "session-metadata-update",
          scope,
          identity,
          expectedRevision,
          values,
        }),
      );
    },
    readLatestAdmission: async (identity, clientId) => {
      checkedDiscoveryTarget(identity, clientId);
      return request<RecordedSessionSummary | undefined>({
        type: "latest-admission",
        identity,
        clientId,
      });
    },
    discoverSubmissions: async (unverifiedIdentity, unverifiedClientId) => {
      const target = checkedDiscoveryTarget(unverifiedIdentity, unverifiedClientId);
      const value = await request<unknown>({ type: "discover", ...target });
      return checkedDiscoveryBatch(value, target);
    },
    lastSequence: () => request<string>({ type: "last-sequence" }),
    close: () => {
      if (closePromise) return closePromise;
      if (phase === "closed") return Promise.resolve();
      if (phase !== "open")
        return Promise.reject(failure ?? new Error("journal worker is not open"));
      phase = "closing";
      sessionPageCursorKey.fill(0);
      closePromise = (async () => {
        try {
          await bounded(
            request<void>({ type: "close" }),
            CLOSE_ACK_TIMEOUT_MS,
            // The worker answers in order, so the oldest unanswered request is the one it is on.
            () =>
              `journal worker close acknowledgement timed out during "${pending.values().next().value?.type}" (${pending.size} unanswered)`,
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
